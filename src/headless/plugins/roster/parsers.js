import api from '../../shared/api/index.js';
import _converse from '../../shared/_converse.js';
import converse from '../../shared/api/public.js';
import log from '@converse/log';
import { CHATROOMS_TYPE } from '../../shared/constants.js';

const { Strophe, sizzle, dayjs, u } = converse.env;

// XEP-0144 says to be suspicious of someone who suggests more than this at once.
export const MAX_SUGGESTED_CONTACTS = 200;

/**
 * @param {Element} stanza
 * @returns {Promise<import('./types').PresenceAttributes>}
 */
export async function parsePresence(stanza) {
    const from = stanza.getAttribute('from');
    const delay = sizzle(`delay[xmlns="${Strophe.NS.DELAY}"]`, stanza).pop();
    const priority_value = stanza.querySelector('priority')?.textContent ?? '0';
    const priority = parseInt(priority_value, 10) || 0;

    const timestamp = delay ? dayjs(delay.getAttribute('stamp')).toISOString() : new Date().toISOString();
    const attrs = {
        bare_jid: Strophe.getBareJidFromJid(from),
        from,
        status: stanza.querySelector('status')?.textContent,
        resource: Strophe.getResourceFromJid(from),
        show: /** @type {import('./types').PresenceShowValues|undefined} */ (stanza.querySelector('show')?.textContent),
        timestamp,
        is_delayed: !!delay,
        type: /** @type {import('./types').PresenceTypes} */ (stanza.getAttribute('type')),
        priority,
        nickname: sizzle(`nick[xmlns="${Strophe.NS.NICK}"]`, stanza).pop()?.textContent,
    };

    /**
     * *Hook* which allows plugins to add additional parsing
     * @event _converse#parsePresence
     */
    return await api.hook('parsePresence', stanza, attrs);
}

/**
 * Parses a message that suggests contacts to add (XEP-0144). Suggestions to
 * delete or modify contacts aren't supported.
 * @param {Element} stanza
 * @returns {import('./types').RosterSuggestion|null} Null if there's nothing to ask the user about
 */
export function parseRosterSuggestion(stanza) {
    if (['error', 'groupchat'].includes(stanza.getAttribute('type'))) return null;

    // Without a `from`, it's from our own account (RFC 6120, 8.1.2.1).
    const from = Strophe.getBareJidFromJid(
        stanza.getAttribute('from') || _converse.session.get('bare_jid'),
    ).toLowerCase();
    // The bare JID of an occupant's private message is the groupchat's, which didn't suggest anything.
    if (_converse.state.chatboxes?.get(from)?.get('type') === CHATROOMS_TYPE) return null;

    const items = sizzle(`> x[xmlns="${Strophe.NS.ROSTERX}"] > item`, stanza);
    if (items.length > MAX_SUGGESTED_CONTACTS) {
        log.warn(`Ignoring the ${items.length} contacts suggested by ${from}, which is too many`);
        return null;
    }

    /** @type {Map<string, import('./types').SuggestedContact>} */
    const contacts = new Map();
    for (const item of items) {
        if (['delete', 'modify'].includes(item.getAttribute('action'))) continue;

        const jid = Strophe.getBareJidFromJid(item.getAttribute('jid') ?? '')?.toLowerCase();
        // Whitespace and invisible characters could make a JID look like another one, or like our own text.
        if (!u.isValidJID(jid) || /[\s\p{C}]/u.test(jid) || contacts.has(jid)) continue;

        const groups = sizzle('> group', item)
            .map(/** @param {Element} g */ (g) => g.textContent.trim())
            .filter(Boolean);
        contacts.set(jid, { jid, name: item.getAttribute('name') || undefined, groups });
    }
    return contacts.size ? { from, contacts: [...contacts.values()] } : null;
}
