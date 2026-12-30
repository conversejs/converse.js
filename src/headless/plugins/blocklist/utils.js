import _converse from '../../shared/_converse.js';
import converse from '../../shared/api/public.js';
import send_api from '../../shared/api/send.js';

const { Strophe, stx, u } = converse.env;

/**
 * Whether someone, or their server, is on the blocklist, as far as it's loaded.
 * @param {string} jid - A bare JID
 * @returns {boolean}
 */
export function isBlocked(jid) {
    const { blocklist } = _converse.state;
    return !!(blocklist?.get(jid) || blocklist?.get(Strophe.getDomainFromJid(jid)));
}

/**
 * Sends an IQ stanza to remove one or more JIDs from the blocklist
 * @param {string|string[]} jid
 */
export async function sendUnblockStanza(jid) {
    const jids = Array.isArray(jid) ? jid : [jid];
    const stanza = stx`
        <iq xmlns="jabber:client" type="set" id="${u.getUniqueId()}">
            <unblock xmlns="${Strophe.NS.BLOCKING}">
                ${jids.map((id) => stx`<item jid="${id}"/>`)}
            </unblock>
        </iq>`;
    await send_api.sendIQ(stanza);
}

/**
 * Sends an IQ stanza to add one or more JIDs from the blocklist
 * @param {string|string[]} jid
 */
export async function sendBlockStanza(jid) {
    const jids = Array.isArray(jid) ? jid : [jid];
    const stanza = stx`
        <iq xmlns="jabber:client" type="set" id="${u.getUniqueId()}">
            <block xmlns="${Strophe.NS.BLOCKING}">
                ${jids.map((id) => stx`<item jid="${id}"/>`)}
            </block>
        </iq>`;
    await send_api.sendIQ(stanza);
}
