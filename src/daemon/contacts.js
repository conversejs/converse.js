/**
 * The `contacts.*` methods: the roster, what's known about a JID, and adding,
 * removing and answering contacts. Those that change the roster also change
 * who sees the account's presence, so they need full access (see access.js).
 * @module @converse/daemon/contacts
 */
import { api } from '@converse/headless';
import { toPresence } from './dto.js';
import { ERRORS, RPCError } from './protocol.js';
import { parseJID, resolveJID } from './resolve.js';
import { requireRoster } from './session.js';
import { conditionOf } from './stanza-errors.js';
import { TIMED_OUT, withTimeout } from './timeout.js';

/**
 * How long a resource gets to answer disco#info before it's reported without
 * identities. A resource that's gone quiet mustn't hold up the whole lookup.
 */
const DISCO_TIMEOUT = 5000;

/**
 */
export function contactMethods() {
    return {
        /**
         * The roster, by name, with a query matching a contact's name or JID
         * ignoring case. The names come from the contacts, so they're untrusted.
         * The note of a request may be a stranger's, so as with the events of
         * requests, only full access gets it.
         * @param {Object} params
         * @param {string} [params.query]
         * @param {import('./types').Client} client
         * @returns {Promise<{ contacts: import('./types').ContactSummary[] }>}
         */
        async 'contacts.list'({ query }, client) {
            if (query !== undefined && typeof query !== 'string') {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"query" must be text.');
            }
            await requireRoster('Listing contacts');
            const wanted = (query ?? '').trim().toLowerCase();
            const contacts = (await api.contacts.get()).map(toContactSummary);
            const matching = contacts.filter(({ jid, name }) => `${name ?? ''} ${jid}`.toLowerCase().includes(wanted));
            matching.sort((a, b) => (a.name ?? a.jid).localeCompare(b.name ?? b.jid));
            if (client.access === 'full') return { contacts: matching };

            return { contacts: matching.map(({ request_message: _request_message, ...contact }) => contact) };
        },

        /**
         * Everything known about a contact: their vCard, and each client they're
         * connected with, with the identities that client advertises. A JID that
         * isn't on the roster is accepted too, and `on_roster` says which it is.
         * @param {Object} params
         * @param {string} params.jid - A JID, or a contact's name
         * @returns {Promise<import('./types').ContactDetails>}
         */
        async 'contacts.whois'({ jid }) {
            await requireRoster('Looking someone up');
            const bare_jid = await resolveJID(jid, 'jid');
            const contact = await api.contacts.get(bare_jid);
            const presence = await api.presences.get(bare_jid);
            const [vcard, resources] = await Promise.all([
                fetchVCard(bare_jid),
                Promise.all(
                    (presence?.resources.models ?? []).map(async (resource) => ({
                        name: resource.get('name'),
                        presence: toPresence(resource.get('show') || resource.get('presence') || 'offline'),
                        priority: resource.get('priority') ?? 0,
                        status: resource.get('status') ?? null,
                        identities: await discoIdentities(`${bare_jid}/${resource.get('name')}`),
                    })),
                ),
            ]);
            return {
                jid: bare_jid,
                name: contact?.getDisplayName({ no_jid: true }) ?? vcard?.fullname ?? null,
                on_roster: !!contact,
                presence: toPresence(contact?.presence?.getStatus() ?? 'offline'),
                vcard,
                resources,
            };
        },

        /**
         * Puts a JID on the roster and asks to see their presence. With
         * `approve`, also lets them see ours before they ask (RFC 6121, 3.4).
         * Adding someone who asked first approves their request, as accepting
         * it in the web UI does. A contact already on the roster gets only
         * what's missing, and the name and groups given, keeping those that
         * aren't, so that a setup script can add the same JID every time. Nothing is sent with the
         * request: a note would be text from us that the contact reads, and
         * nothing needs it.
         * @param {Object} params
         * @param {string} params.jid
         * @param {string} [params.name]
         * @param {string[]} [params.groups]
         * @param {boolean} [params.approve]
         * @returns {Promise<{ contact: import('./types').ContactSummary, added: boolean, changed: boolean, asked: boolean }>}
         *  `added`: they weren't on the roster. For one who was, `changed`: their
         *  name or groups were changed, and `asked`: we asked to see their
         *  presence, having not already
         */
        async 'contacts.add'({ jid, name, groups = [], approve = false }) {
            const bare_jid = parseJID(jid, 'jid');
            if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"name" must be text.');
            }
            if (!Array.isArray(groups) || groups.some((g) => typeof g !== 'string' || !g.trim())) {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"groups" must be a list of group names.');
            }
            if (typeof approve !== 'boolean') {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"approve" must be true or false.');
            }
            await requireRoster('Adding a contact');
            const attrs = {
                jid: bare_jid,
                name: name?.trim(),
                groups: groups.length ? groups.map((g) => g.trim()) : undefined,
            };

            const known = await api.contacts.get(bare_jid);
            const added = !known?.isOnServerRoster();
            const changed = !added && known.differsFrom(attrs);
            const had_asked =
                !added && (known.get('ask') === 'subscribe' || ['to', 'both'].includes(known.get('subscription')));
            let contact;
            try {
                contact = await api.contacts.add(attrs);
                if (approve) contact.approve();
            } catch (e) {
                throw rosterError(e, `add ${bare_jid}`);
            }
            const asked = !added && !had_asked && contact.get('ask') === 'subscribe';
            return { contact: toContactSummary(contact), added, changed, asked };
        },

        /**
         * Takes a contact off the roster. The server then ends both
         * subscriptions, ours to them and theirs to us (RFC 6121, 2.5.2).
         * @param {Object} params
         * @param {string} params.jid - A JID, or a contact's name
         * @returns {Promise<{ jid: string }>}
         */
        async 'contacts.remove'({ jid }) {
            const contact = await requireContact(jid, 'Removing a contact');
            const bare_jid = contact.get('jid');
            try {
                await contact.remove(true);
            } catch (e) {
                throw rosterError(e, `remove ${bare_jid}`);
            }
            return { jid: bare_jid };
        },

        /**
         * Lets a contact see our presence: the answer to their request, or,
         * before they ask, pre-approval of it.
         * @param {Object} params
         * @param {string} params.jid - A JID, or a contact's name
         * @returns {Promise<{ jid: string }>}
         */
        async 'contacts.approve'({ jid }) {
            const contact = await requireContact(jid, 'Approving a contact');
            contact.approve();
            return { jid: contact.get('jid') };
        },

        /**
         * Refuses a contact's request to see our presence, or, if they see it
         * already, stops them. Someone who only asked, and isn't on the roster,
         * is then forgotten, unless we have a conversation with them: they're
         * then still listed, as anyone we chatted with is.
         * @param {Object} params
         * @param {string} params.jid - A JID, or a contact's name
         * @returns {Promise<{ jid: string }>}
         */
        async 'contacts.deny'({ jid }) {
            const contact = await requireContact(jid, 'Denying a contact');
            const bare_jid = contact.get('jid');
            contact.deny();
            return { jid: bare_jid };
        },
    };

    /**
     * The roster contact a client named, refusing anyone who isn't one.
     * @param {unknown} jid
     * @param {string} doing - What the caller is doing, for the error message
     */
    async function requireContact(jid, doing) {
        await requireRoster(doing);
        const bare_jid = await resolveJID(jid, 'jid');
        const contact = await api.contacts.get(bare_jid);
        if (!contact) {
            throw new RPCError(
                ERRORS.NOT_FOUND,
                `${bare_jid} is not a contact, and hasn't asked to be one. List your contacts with "contacts.list".`,
                { see: ['contacts.list'] },
            );
        }
        return contact;
    }

    /**
     * An error from the server, or from sending to it, as the client sees it.
     * @param {unknown} e
     * @param {string} doing
     */
    function rosterError(e, doing) {
        const reason = e instanceof Error ? e.message : String(e);
        return new RPCError(ERRORS.INTERNAL_ERROR, `The server didn't let us ${doing}: ${reason}.`, {
            condition: conditionOf(e),
        });
    }

    /** @param {string} jid */
    async function fetchVCard(jid) {
        try {
            const result = await api.vcard.get(jid);
            if (!result || result.vcard_error) return null;
            return {
                fullname: result.fullname ?? null,
                nickname: result.nickname ?? null,
                email: result.email ?? null,
                url: result.url ?? null,
                role: result.role ?? null,
            };
        } catch {
            return null;
        }
    }

    /**
     * The identities a client advertises, asking it with disco#info if we
     * haven't already. A client that doesn't answer has none.
     * @param {string} full_jid
     */
    async function discoIdentities(full_jid) {
        const entity = await api.disco.entities.get(full_jid, true);
        if (!entity) return [];
        const answered = await withTimeout(entity.waitUntilFeaturesDiscovered, DISCO_TIMEOUT);
        if (answered === TIMED_OUT) return [];
        return entity.identities.models.map((identity) => ({
            category: identity.get('category'),
            type: identity.get('type'),
            name: identity.get('name') ?? null,
        }));
    }
}

/**
 * @param {import('@converse/headless').RosterContact} contact
 * @returns {import('./types').ContactSummary}
 */
export function toContactSummary(contact) {
    return {
        jid: contact.get('jid'),
        name: contact.getDisplayName({ no_jid: true }) ?? null,
        presence: toPresence(contact.presence?.getStatus() ?? 'offline'),
        requesting: !!contact.get('requesting'),
        request_message: contact.get('request_message') ?? null,
    };
}
