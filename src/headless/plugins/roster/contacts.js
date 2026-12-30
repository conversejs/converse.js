import { Collection, Model } from '@converse/skeletor';
import RosterContact from './contact.js';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import log from '@converse/log';
import { initStorage } from '../../utils/storage.js';
import { MAX_SUGGESTED_CONTACTS, parseRosterSuggestion } from './parsers.js';
import { rejectPresenceSubscription, toRosterError } from './utils.js';

const { Strophe, sizzle, stx, u, Stanza } = converse.env;

// How many people's contact suggestions may wait to be put to the user at once.
const MAX_WAITING_SUGGESTIONS = 10;

/**
 * @extends {Collection<RosterContact>}
 */
class RosterContacts extends Collection {
    /** Settles once the user has answered every contact suggestion so far. */
    #suggestions_answered = Promise.resolve();

    /**
     * The suggestions not yet put to the user, by who made them.
     * @type {Map<string, import('./types').RosterSuggestion>}
     */
    #waiting_suggestions = new Map();

    /**
     * Those whose suggestion was declined this session. We ignore what else
     * they suggest, so they can't keep asking.
     * @type {Set<string>}
     */
    #declined_suggesters = new Set();

    constructor() {
        super();
        this.model = RosterContact;
        this.data = null;
    }

    initialize() {
        const bare_jid = _converse.session.get('bare_jid');
        const id = `roster.state-${bare_jid}-${this.get('jid')}`;
        this.state = new Model(/** @type {import('./types').ContactsStateAttrs} */ ({ id, 'collapsed_groups': [] }));
        initStorage(this.state, id);
        this.state.fetch();
        api.listen.on(
            'chatBoxClosed',
            /** @param {import('../../shared/chatbox').default} model */
            (model) => this.removeUnsavedContact(model),
        );
    }

    /**
     * @param {import('../../shared/chatbox').default} model
     */
    removeUnsavedContact(model) {
        const contact = this.get(model.get('jid'));
        if (contact?.isUnsaved() && !contact.get('requesting')) {
            contact.destroy();
        }
    }

    onConnected() {
        // Called as soon as the connection has been established
        // (either after initial login, or after reconnection).
        // Use the opportunity to register stanza handlers.
        this.registerRosterHandler();
        this.registerRosterXHandler();
    }

    /**
     * Register a handler for roster IQ "set" stanzas, which update
     * roster contacts.
     */
    registerRosterHandler() {
        // Register a handler for roster IQ "set" stanzas, which update
        // roster contacts.
        api.connection.get().addHandler(
            /** @param {Element} iq */ (iq) => {
                _converse.state.roster.onRosterPush(iq);
                return true;
            },
            Strophe.NS.ROSTER,
            'iq',
            'set',
        );
    }

    /**
     * Register a handler for RosterX message stanzas, which are
     * used to suggest roster contacts to a user.
     */
    registerRosterXHandler() {
        api.connection.get().addHandler(
            /** @param {Element} msg */ (msg) => {
                /** @type {RosterContacts} */ (_converse.state.roster).onContactsSuggested(msg);
                return true;
            },
            Strophe.NS.ROSTERX,
            'message',
            null,
        );
    }

    /**
     * Reads the roster contacts from the cache.
     * @returns {Promise<any>}
     */
    async fetchCachedContacts() {
        const result = await new Promise((resolve, reject) => {
            this.fetch({
                add: true,
                silent: true,
                success: resolve,
                error: (_, e) => reject(e),
            });
        });
        if (u.isErrorObject(result)) {
            log.error(result);
            // Force a full roster refresh
            _converse.session.save('roster_cached', false);
            this.data.save('version', undefined);
        }
        return result;
    }

    /**
     * Fetches the roster contacts, first by trying the browser cache,
     * and if that's empty, then by querying the XMPP server.
     * @param {boolean} [read_cache=true] - Whether to read the cache, which
     *  can be left out if it has already been read.
     * @returns {promise} Promise which resolves once the contacts have been fetched.
     */
    async fetchRosterContacts(read_cache = true) {
        const result = read_cache ? await this.fetchCachedContacts() : this;

        if (_converse.session.get('roster_cached')) {
            /**
             * The contacts roster has been retrieved from the local cache
             * @event _converse#cachedRoster
             * @type {RosterContacts}
             * @example _converse.api.listen.on('cachedRoster', (items) => { ... });
             * @example _converse.api.waitUntil('cachedRoster').then(items => { ... });
             */
            api.trigger('cachedRoster', result);
        } else {
            api.connection.get().send_initial_presence = true;
            return _converse.state.roster.fetchFromServer();
        }
    }

    /**
     * Someone suggests contacts to add (XEP-0144). Anyone can send this, so
     * nobody is added unless the user agrees. Suggestions are put to the user
     * one at a time. What someone suggests while their earlier suggestion
     * waits for its turn, is added to it.
     * @param {Element} msg
     * @returns {Promise<void>} Resolves once the suggestions so far have been dealt with
     */
    async onContactsSuggested(msg) {
        const suggestion = parseRosterSuggestion(msg);
        if (!suggestion) return;

        const { from, contacts } = suggestion;
        // So that they don't take the place of someone we'd ask about.
        if (this.#declined_suggesters.has(from)) return;

        const waiting = this.#waiting_suggestions.get(from);
        if (waiting) {
            const jids = waiting.contacts.map(({ jid }) => jid);
            const added = contacts.filter(({ jid }) => !jids.includes(jid));
            if (jids.length + added.length > MAX_SUGGESTED_CONTACTS) {
                log.warn(`Ignoring more contacts suggested by ${from}, who suggests too many`);
            } else {
                waiting.contacts.push(...added);
            }
        } else if (this.#waiting_suggestions.size >= MAX_WAITING_SUGGESTIONS) {
            log.warn(`Ignoring the contacts suggested by ${from}, as too many suggestions are waiting`);
        } else {
            const session = _converse.session;
            this.#waiting_suggestions.set(from, suggestion);
            this.#suggestions_answered = this.#suggestions_answered
                .then(() => this.#handleSuggestion(suggestion, session))
                .catch((e) => log.error(e));
        }
        await this.#suggestions_answered;
    }

    /**
     * Whether we may put someone's suggestion to the user.
     * @param {string} from
     * @returns {boolean}
     */
    #maySuggest(from) {
        if (this.#declined_suggesters.has(from)) return false;

        return (
            api.settings.get('allow_non_roster_messaging') || this.isSelf(from) || !!this.get(from)?.isOnServerRoster()
        );
    }

    /**
     * Adds the suggested contacts that the user approves.
     * @param {import('./types').RosterSuggestion} suggestion
     * @param {Model} session - The session it arrived in. Another account may
     *  have logged in before it's asked about or answered.
     */
    async #handleSuggestion({ from, contacts }, session) {
        await api.waitUntil('rosterContactsFetched');
        // From here on, what else they suggest is asked about separately.
        this.#waiting_suggestions.delete(from);
        if (session !== _converse.session) return;

        if (!this.#maySuggest(from)) {
            log.warn(`Ignoring the contacts suggested by ${from}`);
            return;
        }
        const isUnknown = /** @param {{ jid: string }} contact */ ({ jid }) =>
            !this.isSelf(jid) && !this.get(jid)?.isOnServerRoster();
        const unknown = contacts.filter(isUnknown);
        if (!unknown.length) return;

        /**
         * *Hook* which is used to ask the user which of the contacts that
         * someone suggests (XEP-0144) should be added to the roster.
         *
         * Everything in it, except for `from`, is written by the sender, who can be anyone.
         *
         * It's meant for consumers of `@converse/headless` to subscribe to
         * this hook, ask the user, and return the JIDs of the contacts that
         * they approve, or an empty array if they decline. Without a
         * listener, it returns null and nobody is added.
         *
         * @event _converse#confirmRosterSuggestion
         */
        const approved = await api.hook('confirmRosterSuggestion', { from, contacts: unknown }, null);
        if (!approved) return;

        const to_add = unknown.filter(({ jid }) => approved.includes(jid));
        if (!to_add.length) this.#declined_suggesters.add(from);

        for (const contact of to_add) {
            if (session !== _converse.session) return;
            // Added in the meantime, by the user or on another device.
            if (!isUnknown(contact)) continue;
            try {
                await this.addContact(contact);
            } catch (e) {
                log.error(`Could not add the suggested contact ${contact.jid}`);
                log.error(e);
            }
        }
    }

    /**
     * @param {string} jid
     */
    isSelf(jid) {
        return u.isSameBareJID(jid, api.connection.get().jid);
    }

    /**
     * Send an IQ stanza to the XMPP server to add a new roster contact.
     * @param {{ jid: string, name?: string, groups?: string[] }} attributes
     * @returns {Promise<Element>}
     * @throws {Error} If the server refused, or didn't answer in time
     */
    async sendContactAddIQ(attributes) {
        const { jid } = attributes;
        const name = attributes.name ? attributes.name : null;
        // A group named twice is a bad request (RFC 6121, 2.3.3).
        const groups = [...new Set(attributes.groups ?? [])];
        const iq = stx`
            <iq type="set" xmlns="jabber:client">
                <query xmlns="${Strophe.NS.ROSTER}">
                    <item jid="${jid}" ${name ? Stanza.unsafeXML(`name="${Strophe.xmlescape(name)}"`) : ''}>
                        ${groups?.map(/** @param {string} g */ (g) => stx`<group>${g}</group>`)}
                    </item>
                </query>
            </iq>`;
        try {
            return await api.sendIQ(iq);
        } catch (e) {
            throw await toRosterError(e);
        }
    }

    /**
     * Adds a {@link RosterContact} instance to {@link RosterContacts} and
     * optionally (if subscribe=true) subscribe to the contact's presence
     * updates which also adds the contact to the roster on the XMPP server.
     *
     * Someone already known locally, but not on the roster held by the
     * server, is put on it. If they asked to see our presence, that accepts
     * their request. A contact already on it gets the name and groups given,
     * keeping those that aren't, and is only subscribed to if we haven't
     * already asked.
     * @param {import('./types').RosterContactAttributes} attributes
     * @param {boolean} [persist=true] - Whether the contact should be persisted to the user's roster.
     * @param {boolean} [subscribe=true] - Whether we should subscribe to the contacts presence updates.
     * @param {string} [message=''] - An optional message to include with the presence subscription
     * @returns {Promise<RosterContact>}
     */
    async addContact(attributes, persist = true, subscribe = true, message = '') {
        const { jid, name } = attributes ?? {};
        if (!jid || !u.isValidJID(jid)) throw new Error('Invalid JID provided to addContact');
        if (attributes.groups) attributes = { ...attributes, groups: [...new Set(attributes.groups)] };

        await api.waitUntil('rosterContactsFetched');

        const existing = this.get(Strophe.getBareJidFromJid(jid).toLowerCase());
        if (existing) return await this.#completeContact(existing, attributes, persist, subscribe, message);

        if (persist) {
            await this.sendContactAddIQ(attributes);
        }

        const contact = await this.create(
            {
                ...{
                    ask: undefined,
                    nickname: name,
                    groups: [],
                    requesting: false,
                    subscription: persist ? 'none' : undefined,
                },
                ...attributes,
            },
            { sort: false },
        );

        if (contact && subscribe) contact.subscribeToPresence(message);

        return contact;
    }

    /**
     * @param {RosterContact} contact
     * @param {import('./types').RosterContactAttributes} attributes
     * @param {boolean} persist
     * @param {boolean} subscribe
     * @param {string} message
     * @returns {Promise<RosterContact>}
     */
    async #completeContact(contact, attributes, persist, subscribe, message) {
        if (!persist) return contact;

        const nickname = attributes.name || contact.get('nickname');
        const groups = attributes.groups ?? contact.get('groups') ?? [];
        if (contact.isOnServerRoster()) {
            if (contact.differsFrom(attributes)) {
                await this.sendContactAddIQ({ jid: contact.get('jid'), name: nickname, groups });
                contact.save({ nickname, groups });
            }
            const subscribed = ['to', 'both'].includes(contact.get('subscription'));
            if (subscribe && !subscribed && contact.get('ask') !== 'subscribe') contact.subscribeToPresence(message);
            return contact;
        }
        // Read before the roster push that answers the roster set clears it.
        const asked = contact.get('requesting');
        await this.sendContactAddIQ({ jid: contact.get('jid'), name: nickname, groups });
        contact.save({ nickname, groups, subscription: 'none' });
        if (asked) contact.authorize();
        if (subscribe) contact.subscribeToPresence(message);
        return contact;
    }

    /**
     * @param {import('./types').PresenceAttributes} attrs
     * @param {string} [auth_msg=''] - Optional message to be included in the
     *   authorization of the contacts subscription request.
     * @param {string} [sub_msg=''] - Optional message to be included in our
     *   reciprocal subscription request.
     */
    async subscribeBack(attrs, auth_msg = '', sub_msg = '') {
        const bare_jid = attrs.bare_jid;
        const contact = this.get(bare_jid);
        const { RosterContact } = _converse.exports;
        if (contact instanceof RosterContact) {
            contact.authorize().subscribeToPresence();
        } else {
            // Can happen when a subscription is retried or roster was deleted
            const contact = await this.addContact({
                jid: bare_jid,
                name: attrs.nickname,
                groups: [],
                subscription: 'from',
            });
            if (contact instanceof RosterContact) {
                contact.authorize(auth_msg).subscribeToPresence(sub_msg);
            }
        }
    }

    /**
     * Handle roster updates from the XMPP server.
     * See: https://xmpp.org/rfcs/rfc6121.html#roster-syntax-actions-push
     * @param {Element} iq - The IQ stanza received from the XMPP server.
     */
    onRosterPush(iq) {
        const id = iq.getAttribute('id');
        const from = iq.getAttribute('from');
        const bare_jid = _converse.session.get('bare_jid');
        if (from && from !== bare_jid) {
            // https://tools.ietf.org/html/rfc6121#page-15
            //
            // A receiving client MUST ignore the stanza unless it has no 'from'
            // attribute (i.e., implicitly from the bare JID of the user's
            // account) or it has a 'from' attribute whose value matches the
            // user's bare JID <user@domainpart>.
            log.warn(`Ignoring roster illegitimate roster push message from ${iq.getAttribute('from')}`);
            return;
        }
        api.send(stx`<iq type="result" id="${id}" from="${api.connection.get().jid}" xmlns="jabber:client" />`);

        const query = sizzle(`query[xmlns="${Strophe.NS.ROSTER}"]`, iq).pop();
        this.data.save('version', query.getAttribute('ver'));

        const items = sizzle(`item`, query);
        if (items.length > 1) {
            log.error(iq);
            throw new Error('Roster push query may not contain more than one "item" element.');
        }
        if (items.length === 0) {
            log.warn(iq);
            log.warn('Received a roster push stanza without an "item" element.');
            return;
        }

        this.updateContact(items.pop());
        /**
         * When the roster receives a push event from server (i.e. new entry in your contacts roster).
         * @event _converse#rosterPush
         * @type {Element}
         * @example _converse.api.listen.on('rosterPush', iq => { ... });
         */
        api.trigger('rosterPush', iq);
        return;
    }

    shouldUseRosterVersioning() {
        return (
            api.settings.get('enable_roster_versioning') &&
            this.data.get('version') &&
            api.disco.stream.getFeature('ver', 'urn:xmpp:features:rosterver')
        );
    }

    /**
     * Fetches the roster from the XMPP server and updates the local state
     * @emits _converse#roster
     * @returns {Promise}
     */
    async fetchFromServer() {
        const stanza = stx`
            <iq type="get" id="${u.getUniqueId('roster')}" xmlns="jabber:client">
                <query xmlns="${Strophe.NS.ROSTER}"
                    ${this.shouldUseRosterVersioning() ? Stanza.unsafeXML(`ver="${this.data.get('version')}"`) : ''}>
                </query>
            </iq>`;

        const iq = await api.sendIQ(stanza, null, false);

        if (iq.getAttribute('type') === 'result') {
            const query = sizzle(`query[xmlns="${Strophe.NS.ROSTER}"]`, iq).pop();
            if (query) {
                const items = sizzle(`item`, query);
                if (!this.data.get('version') && this.models.length) {
                    // We're getting the full roster, so remove all cached
                    // contacts that aren't included in it.
                    const jids = items.map(/** @param {Element} item */ (item) => item.getAttribute('jid'));
                    this.forEach((m) => !m.get('requesting') && !jids.includes(m.get('jid')) && m.destroy());
                }
                items.forEach((item) => this.updateContact(item));
                this.data.save('version', query.getAttribute('ver'));
            }
        } else if (!u.isServiceUnavailableError(iq)) {
            // Some unknown error happened, so we will try to fetch again if the page reloads.
            log.error(iq);
            log.error('Error while trying to fetch roster from the server');
            return;
        }

        _converse.session.save('roster_cached', true);
        /**
         * When the roster has been received from the XMPP server.
         * See also the `cachedRoster` event further up, which gets called instead of
         * `roster` if its already in the cache.
         * @event _converse#roster
         * @type {Element}
         * @example _converse.api.listen.on('roster', iq => { ... });
         * @example _converse.api.waitUntil('roster').then(iq => { ... });
         */
        api.trigger('roster', iq);
    }

    /**
     * Update or create RosterContact models based on the given `item` XML
     * node received in the resulting IQ stanza from the server.
     * @param {Element} item
     */
    updateContact(item) {
        const jid = item.getAttribute('jid');
        const contact = this.get(jid);
        const subscription = item.getAttribute('subscription');
        if (subscription === 'remove') {
            return contact?.destroy();
        }

        const ask = item.getAttribute('ask');
        const nickname = item.getAttribute('name');
        const groups = [
            ...new Set(
                sizzle('group', item)
                    .map((e) => e.textContent?.trim())
                    .filter((n) => n),
            ),
        ];

        if (contact) {
            // A pending request is only answered once we share our presence with them.
            const requesting = ['from', 'both'].includes(subscription) ? null : contact.get('requesting');
            const request_message = requesting ? contact.get('request_message') : null;
            contact.save({ subscription, ask, nickname, groups, requesting, request_message });
        } else {
            this.create({ nickname, ask, groups, jid, subscription }, { sort: false });
        }
    }

    /**
     * Mark someone as asking to see our presence. Someone not on the roster
     * is added locally only, without a subscription, as the server's roster
     * doesn't hold them.
     * @param {import('./types').PresenceAttributes} attrs
     */
    addContactRequest(attrs) {
        const request_message = attrs.status ?? null;
        let contact = this.get(attrs.bare_jid);
        if (contact) {
            contact.save({ requesting: true, request_message });
        } else {
            const user_data = {
                jid: attrs.bare_jid,
                ask: null,
                requesting: true,
                nickname: attrs.nickname,
                request_message,
            };
            contact = /** @type {RosterContact} */ (this.create(user_data));
        }
        /**
         * Triggered when someone has requested to subscribe to your presence (i.e. to be your contact).
         * @event _converse#contactRequest
         * @type {RosterContact}
         * @example _converse.api.listen.on('contactRequest', contact => { ... });
         */
        api.trigger('contactRequest', contact);
    }

    /**
     * Forget a request that was still unanswered: they withdrew it, or we now decline it.
     * @param {RosterContact} contact
     */
    cancelContactRequest(contact) {
        if (contact.isUnsaved() && !_converse.state.chatboxes?.get(contact.get('jid'))) {
            contact.destroy();
        } else {
            contact.save({ requesting: false, request_message: null });
        }
    }

    /**
     * Whether the `allow_contact_requests` setting lets someone ask to see our
     * presence. When it lists who may, so may those we have a subscription
     * with, as rejecting them would end it. This is checked before
     * `auto_subscribe`, which only applies to those who may ask.
     * @param {string} bare_jid
     * @returns {boolean}
     */
    #mayRequest(bare_jid) {
        const allowed = api.settings.get('allow_contact_requests');
        if (!Array.isArray(allowed)) return !!allowed;

        return allowed.some((jid) => u.isSameBareJID(jid, bare_jid)) || !!this.get(bare_jid)?.hasSubscription();
    }

    /**
     * @param {import('./types').PresenceAttributes} attrs
     */
    handleIncomingSubscription(attrs) {
        const from = attrs.from;
        const bare_jid = attrs.bare_jid;
        const contact = this.get(bare_jid);

        if (!this.#mayRequest(bare_jid)) {
            const { __ } = _converse;
            rejectPresenceSubscription(from, __('This client does not allow presence subscriptions'));
            // Stored before requests were disallowed, and now sent again by the server.
            if (contact?.get('requesting')) this.cancelContactRequest(contact);
            return;
        }
        if (api.settings.get('auto_subscribe')) {
            if (!contact || contact.get('subscription') !== 'to') {
                this.subscribeBack(attrs);
            } else {
                contact.authorize();
            }
        } else if (contact?.get('requesting')) {
            // Already asked: the server redelivers a pending request at every login.
            return;
        } else if (contact?.hasSubscription()) {
            contact.authorize();
        } else {
            this.addContactRequest(attrs);
        }
    }

    /**
     * @param {import('./types').PresenceAttributes} attrs
     */
    handleOwnPresence(attrs) {
        const { from, resource, show, type: presence_type } = attrs;
        const { profile } = _converse.state;

        if (
            api.connection.get().jid !== from &&
            presence_type !== 'unavailable' &&
            (api.settings.get('synchronize_availability') === true ||
                api.settings.get('synchronize_availability') === resource)
        ) {
            // Another resource has changed its status and
            // synchronize_availability option set to update,
            // we'll update ours as well.
            profile.save({ show, presence: 'online', status_message: attrs.status }, { silent: true });
        }
        if (_converse.session.get('jid') === from && presence_type === 'unavailable') {
            // XXX: We've received an "unavailable" presence from our
            // own resource. Apparently this happens due to a
            // Prosody bug, whereby we send an IQ stanza to remove
            // a roster contact, and Prosody then sends
            // "unavailable" globally, instead of directed to the
            // particular user that's removed.
            //
            // Here is the bug report: https://prosody.im/issues/1121
            //
            // I'm not sure whether this might legitimately happen
            // in other cases.
            //
            // As a workaround for now we simply send our presence again,
            // otherwise we're treated as offline.
            api.user.presence.send();
        }
    }

    /**
     * @param {import('./types').PresenceAttributes} attrs
     */
    presenceHandler(attrs) {
        if (attrs.type === 'error') return true;
        if (attrs.is_muc) return true;

        const { bare_jid, type: presence_type } = attrs;

        if (this.isSelf(bare_jid)) {
            return this.handleOwnPresence(attrs);
        }

        const contact = this.get(bare_jid);
        if (contact && contact.get('status') !== attrs.status) {
            contact.save({ status: attrs.status });
        }

        if (presence_type === 'subscribed') {
            contact?.ackSubscribe();
        } else if (presence_type === 'unsubscribed') {
            contact?.ackUnsubscribe();
        } else if (presence_type === 'unsubscribe') {
            if (contact?.get('requesting')) this.cancelContactRequest(contact);
            return;
        } else if (presence_type === 'subscribe') {
            this.handleIncomingSubscription(attrs);
        } else if (contact) {
            const previous = contact.getStatus();
            if (presence_type === 'unavailable') {
                contact.presence.removeResource(attrs);
            } else {
                // presence_type is undefined, i.e. an "available" presence
                contact.presence.addResource(attrs);
            }
            // When a session is resumed, the server resends what we missed, with a delay stamp too. That's news.
            const is_initial = !!attrs.is_delayed && !api.connection.get().hasResumed();
            /**
             * Triggered for each presence a contact sends to say whether they're
             * available, once it has been processed. Unlike `contactPresenceChanged`,
             * it isn't triggered when we reset the presences ourselves, as we do
             * when reconnecting.
             * @event _converse#contactPresenceReceived
             * @type {import('./types').ContactPresenceEventData}
             * @example _converse.api.listen.on('contactPresenceReceived', ({ contact, previous }) => { ... });
             */
            api.trigger('contactPresenceReceived', { contact, previous, is_initial });
        }
    }
}

export default RosterContacts;
