import { Model } from '@converse/skeletor';
import '../../plugins/status/api.js';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import ColorAwareModel from '../../shared/color.js';
import ModelWithVCard from '../../shared/model-with-vcard.js';
import { rejectPresenceSubscription, toRosterError } from './utils.js';

const { Strophe, stx } = converse.env;

class RosterContact extends ModelWithVCard(ColorAwareModel(Model)) {
    get idAttribute() {
        return 'jid';
    }

    defaults() {
        return {
            groups: [],
            num_unread: 0,
        };
    }

    initialize(attrs) {
        super.initialize();
        this.initialized = this.setup(attrs);
    }

    async setup(attrs) {
        this.lazy_load_vcard = true;

        // Set before waiting for presences, which may only come once
        // connected, so that it can't undo what changed in the meantime.
        const { jid } = attrs;
        this.set({
            ...attrs,
            ...{
                jid: Strophe.getBareJidFromJid(jid).toLowerCase(),
                user_id: Strophe.getNodeFromJid(jid),
            },
        });
        await this.setPresence();
        /**
         * When a contact's presence status has changed.
         * The presence status is either `online`, `offline`, `dnd`, `away` or `xa`.
         * @event _converse#contactPresenceChanged
         * @type {RosterContact}
         * @example _converse.api.listen.on('contactPresenceChanged', contact => { ... });
         */
        this.listenTo(this.presence, 'change:show', () => api.trigger('contactPresenceChanged', this));
        this.listenTo(this.presence, 'change:show', () => this.trigger('presence:change'));
        this.listenTo(this.presence, 'change:presence', () => api.trigger('contactPresenceChanged', this));
        this.listenTo(this.presence, 'change:presence', () => this.trigger('presence:change'));
        this.listenTo(this.presence, 'change:is_bot', () => this.trigger('presence:change'));
        /**
         * Synchronous event which provides a hook for further initializing a RosterContact
         * @event _converse#rosterContactInitialized
         * @param {RosterContact} contact
         */
        await api.trigger('rosterContactInitialized', this, { synchronous: true });
    }

    async setPresence() {
        const jid = this.get('jid');
        await api.waitUntil('presencesInitialized');
        const { presences } = _converse.state;
        this.presence = presences.get(jid) || presences.create({ jid });
    }

    getStatus() {
        return this.presence?.getStatus() || 'offline';
    }

    /**
     * Whether this contact receives our presence, i.e. a subscription of
     * 'from' or 'both' (RFC 6121 § 3).
     * @returns {boolean}
     */
    seesOurPresence() {
        return ['from', 'both'].includes(this.get('subscription'));
    }

    /**
     * Whether there's a subscription between us, in either direction, or we
     * asked for one.
     * @returns {boolean}
     */
    hasSubscription() {
        return ['to', 'from', 'both'].includes(this.get('subscription')) || this.get('ask') === 'subscribe';
    }

    async openChat() {
        return await api.chats.open(this.get('jid'), {}, true);
    }

    /**
     * @param {import('./types').ContactDisplayNameOptions} [options]
     * @returns {string}
     */
    getDisplayName(options) {
        return this.get('nickname') || this.vcard?.getName() || (options?.no_jid ? null : this.get('jid'));
    }

    /**
     * Send a presence subscription request to this roster contact
     * @param {string} [message] - An optional message to explain the
     *      reason for the subscription request.
     */
    subscribeToPresence(message) {
        api.user.presence.send({
            type: 'subscribe',
            to: this.get('jid'),
            status: message,
        });
        this.save('ask', 'subscribe'); // ask === 'subscribe' Means we have asked to subscribe to them.
        return this;
    }

    /**
     * Upon receiving the presence stanza of type "subscribed",
     * the user SHOULD acknowledge receipt of that subscription
     * state notification by sending a presence stanza of type
     * "subscribe" to the contact
     */
    ackSubscribe() {
        api.user.presence.send({ type: 'subscribe', to: this.get('jid') });
    }

    /**
     * Upon receiving the presence stanza of type "unsubscribed",
     * the user SHOULD acknowledge receipt of that subscription state
     * notification by sending a presence stanza of type "unsubscribe"
     * this step lets the user's server know that it MUST no longer
     * send notification of the subscription state change to the user.
     */
    ackUnsubscribe() {
        api.send(stx`<presence type="unsubscribe" to="${this.get('jid')}" xmlns="jabber:client"></presence>`);
        this.sendRosterRemoveStanza();
        this.destroy();
    }

    /**
     * Unauthorize this contact's presence subscription
     * @param {string} [message] - Optional message to send to the person being unauthorized
     */
    unauthorize(message) {
        rejectPresenceSubscription(this.get('jid'), message);
        this.save({ requesting: false, request_message: null });
        return this;
    }

    /**
     * Let this contact see our presence: accept their request, or, if they
     * haven't asked, pre-approve it.
     */
    approve() {
        if (this.get('requesting')) return this.authorize();
        if (!this.seesOurPresence()) this.preApprove();
        return this;
    }

    /**
     * Refuse this contact's request to see our presence, or stop them seeing
     * it. Someone who isn't on the roster held by the server is then
     * forgotten, or, while we have a chat open with them, kept only for it.
     */
    deny() {
        const on_roster = this.isOnServerRoster();
        this.unauthorize();
        if (on_roster) return;

        const jid = this.get('jid');
        if (_converse.state.chatboxes?.get(jid)) {
            this.save({ subscription: undefined });
        } else {
            this.destroy();
        }
    }

    /**
     * Let this contact see our presence before they ask, so that their
     * request is accepted without an answer from us. See RFC 6121, 3.4.
     * Their subscription doesn't change until they ask.
     */
    preApprove() {
        api.send(stx`<presence to="${this.get('jid')}" type="subscribed" xmlns="jabber:client"/>`);
        return this;
    }

    /**
     * Authorize presence subscription
     * @param {string} [message] - Optional message to send to the person being authorized
     */
    authorize(message) {
        api.send(stx`
            <presence
                to="${this.get('jid')}"
                type="subscribed"
                xmlns="jabber:client">
                    ${message && message !== '' ? stx`<status>${message}</status>` : ''}
            </presence>`);

        this.save({
            requesting: false,
            request_message: null,
            subscription: 'from',
        });
        return this;
    }

    /**
     * Remove this contact from the roster
     * @param {boolean} [unauthorize] - Whether to also unauthorize the
     * @returns {Promise<void>}
     * @throws {Error} If the server refused, or didn't answer in time
     */
    async remove(unauthorize) {
        if (!this.isOnServerRoster()) {
            this.destroy();
            return;
        }
        if (this.get('ask') === 'subscribe' || this.get('subscription') === 'to') {
            // See: https://datatracker.ietf.org/doc/html/rfc6121#section-3.3.1
            api.send(stx`<presence type="unsubscribe" to="${this.get('jid')}" xmlns="jabber:client"></presence>`);
        }
        if (unauthorize && this.seesOurPresence()) {
            // See: https://datatracker.ietf.org/doc/html/rfc6121#section-3.2.1
            this.unauthorize();
        }
        const promise = this.sendRosterRemoveStanza();
        if (this.collection) this.destroy();

        try {
            await promise;
        } catch (e) {
            throw await toRosterError(e);
        }
    }

    /**
     * @param {import('./types').RosterContactUpdateAttrs} attrs
     * @returns {Promise}
     */
    async update(attrs) {
        this.save(attrs);
        return await api.sendIQ(
            stx`<iq xmlns="jabber:client" type="set">
                <query xmlns="${Strophe.NS.ROSTER}">
                    <item jid="${this.get('jid')}" name="${this.get('nickname')}">
                        ${this.get('groups')?.map(/** @param {string} group */ (group) => stx`<group>${group}</group>`)}
                    </item>
                </query>
            </iq>`,
        );
    }

    /**
     * Instruct the XMPP server to remove this contact from our roster
     * @returns {Promise}
     */
    async sendRosterRemoveStanza() {
        const iq = stx`<iq type="set" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.ROSTER}">
                <item jid="${this.get('jid')}" subscription="remove"/>
            </query>
        </iq>`;
        return await api.sendIQ(iq);
    }

    /**
     * Whether this contact is only known locally: someone we chatted with
     * without adding them.
     */
    isUnsaved() {
        return this.get('subscription') === undefined;
    }

    /**
     * Whether a name or groups would change this contact's. One that isn't
     * given changes nothing.
     * @param {{ name?: string, groups?: string[] }} attrs
     * @returns {boolean}
     */
    differsFrom({ name, groups }) {
        if (name && name !== this.get('nickname')) return true;
        if (!groups) return false;

        const current = this.get('groups') ?? [];
        const wanted = new Set(groups);
        return wanted.size !== current.length || current.some((g) => !wanted.has(g));
    }

    /**
     * Whether the server holds this contact on our roster. Someone we only
     * chatted with, or who only asked to see our presence, isn't on it.
     */
    isOnServerRoster() {
        return !this.isUnsaved();
    }
}

export default RosterContact;
