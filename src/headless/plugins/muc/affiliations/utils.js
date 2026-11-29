/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 * @typedef {import('../types').MemberListItem} MemberListItem
 * @typedef {import('../types').AffiliationChange} User
 * @typedef {import('@converse/skeletor').Model} Model
 * @typedef {typeof import('../constants').AFFILIATIONS} AFFILIATIONS
 */
import _converse from '../../../shared/_converse.js';
import api from '../../../shared/api/index.js';
import converse from '../../../shared/api/public.js';
import log from '@converse/log';
import { parseMemberListIQ } from '../parsers.js';
import { sendRoomIQ } from '../utils.js';
import { StanzaError, TimeoutError } from '../../../shared/errors.js';
import { parseErrorStanza } from '../../../shared/parsers.js';

const { Stanza, Strophe, u, stx } = converse.env;

/** @type {import('../types').AffiliationListName[]} */
export const AFFILIATION_LISTS = ['owner', 'admin', 'member', 'outcast'];

/**
 * The groupchat's affiliation lists that we may see: an admin sees the members
 * and outcasts, an owner the owners and admins too. A list we may not see is
 * left out.
 * @param {string} muc_jid
 * @returns {Promise<import('../types').AffiliationLists>}
 */
export async function fetchAffiliationLists(muc_jid) {
    const lists = await Promise.all(
        AFFILIATION_LISTS.map(async (affiliation) => {
            try {
                const result = await sendRoomIQ(stx`
                    <iq to="${muc_jid}" type="get" xmlns="jabber:client">
                        <query xmlns="${Strophe.NS.MUC_ADMIN}"><item affiliation="${affiliation}"/></query>
                    </iq>`);
                const jids = parseMemberListIQ(result)
                    .filter((item) => item.jid)
                    .map((item) => Strophe.getBareJidFromJid(item.jid).toLowerCase());
                return [affiliation, jids.sort()];
            } catch (e) {
                if (isRefusal(e)) return null;
                throw e;
            }
        }),
    );
    return Object.fromEntries(lists.filter(Boolean));
}

/**
 * Whether a request was turned down for want of a higher affiliation.
 * @param {unknown} e
 */
export const isRefusal = (e) =>
    e instanceof StanzaError && ['forbidden', 'not-allowed', 'not-authorized'].includes(e.name);

/** How far each affiliation reaches, above having none (0). */
const RANK = { member: 1, admin: 2, owner: 3 };

/**
 * Whether a JID with an affiliation (or none) may be given another: only a
 * promotion, a ban of a JID with none, or, if asked for explicitly, the lift
 * of a ban. Nobody is demoted or banned who has an affiliation: a JID has only
 * one affiliation, so giving it another would take the one it has away.
 * @param {string|undefined} from - The JID's affiliation now, if any
 * @param {string} to - The one asked for
 * @param {boolean} unban - Whether its ban is to be lifted
 */
function mayGrant(from, to, unban) {
    if (from === 'outcast') return unban;
    if (to === 'outcast') return !from;
    return RANK[to] > (RANK[from] ?? 0);
}

/**
 * Gives each JID listed the affiliation it's listed under, where that's a
 * promotion, a ban of a JID with no affiliation, or the lift of a ban asked
 * for in `unban` (see {@link mayGrant}). Any other JID keeps its affiliation,
 * and is reported as kept. A JID that isn't listed keeps its affiliation too,
 * unless it's banned and in `unban`, which leaves it with none.
 * @param {string} muc_jid
 * @param {import('../types').AffiliationLists} wanted - Bare JIDs by affiliation
 * @param {Object} [options]
 * @param {string[]} [options.unban] - The bare JIDs whose ban may be lifted
 * @param {boolean} [options.dry_run] - Say what would change, and change nothing
 * @returns {Promise<import('../types').AffiliationGrants>}
 */
export async function grantAffiliations(muc_jid, wanted, { unban = [], dry_run = false } = {}) {
    const current = await fetchAffiliationLists(muc_jid);
    /** @type {Map<string, import('../types').MUCAffiliation>} */
    const affiliation_of = new Map();
    Object.entries(current).forEach(([a, jids]) =>
        jids.forEach((j) => affiliation_of.set(j, /** @type {import('../types').MUCAffiliation} */ (a))),
    );
    const lifting = new Set(unban);
    /** @type {import('../types').AffiliationGrant[]} */
    const granted = [];
    /** @type {import('../types').AffiliationKept[]} */
    const kept = [];
    for (const [name, jids] of Object.entries(wanted)) {
        const affiliation = /** @type {import('../types').MUCAffiliation} */ (name);
        for (const jid of jids) {
            const has = affiliation_of.get(jid);
            if (has === affiliation) continue;

            if (mayGrant(has, affiliation, lifting.has(jid))) granted.push({ jid, affiliation });
            else kept.push({ jid, affiliation: has, asked: affiliation });
            lifting.delete(jid);
        }
    }
    // Unbanned, but not listed under an affiliation to give it instead.
    for (const jid of lifting) {
        if (affiliation_of.get(jid) === 'outcast') granted.push({ jid, affiliation: 'none' });
    }
    if (!dry_run && granted.length) {
        try {
            await setAffiliations(muc_jid, granted);
        } catch (e) {
            // Rejected with null if nothing answered in time.
            const error = await parseErrorStanza(/** @type {Element|Error|null} */ (e));
            throw error ?? new TimeoutError(`${muc_jid} didn't answer`);
        }
    }
    return { granted, kept };
}

/**
 * Sends an IQ stanza to the server, asking it for the relevant affiliation list .
 * Returns an array of {@link MemberListItem} objects, representing occupants
 * that have the given affiliation.
 * See: https://xmpp.org/extensions/xep-0045.html#modifymember
 * @param {import('../types').NonOutcastAffiliation} affiliation
 * @param {string} muc_jid - The JID of the MUC for which the affiliation list should be fetched
 * @returns {Promise<MemberListItem[]|Error>}
 */
export async function getAffiliationList(affiliation, muc_jid) {
    const iq = stx`
        <iq xmlns="jabber:client" to="${muc_jid}" type="get">
            <query xmlns="${Strophe.NS.MUC_ADMIN}">
                <item affiliation="${affiliation}"/>
            </query>
        </iq>`;

    const result = await api.sendIQ(iq, null, false);
    if (result === null) {
        const err_msg = `Error: timeout while fetching ${affiliation} list for MUC ${muc_jid}`;
        const err = new Error(err_msg);
        log.warn(err_msg);
        return err;
    }
    if (u.isErrorStanza(result)) {
        const err_msg = `Error: not allowed to fetch ${affiliation} list for MUC ${muc_jid}`;
        const err = new Error(err_msg);
        log.warn(err_msg);
        log.warn(result);
        return err;
    }
    return parseMemberListIQ(result)
        .filter((p) => p)
        .sort((a, b) => (a.nick < b.nick ? -1 : a.nick > b.nick ? 1 : 0));
}

/**
 * Send IQ stanzas to the server to modify affiliations for users in this groupchat.
 * See: https://xmpp.org/extensions/xep-0045.html#modifymember
 * @param {String|Array<String>} muc_jid - The JID(s) of the MUCs in which the
 * @param {Array<User>} users
 * @returns {Promise}
 */
export function setAffiliations(muc_jid, users) {
    const affiliations = [...new Set(users.map((u) => u.affiliation))];
    return Promise.all(affiliations.map((a) => setAffiliation(a, muc_jid, users)));
}

/**
 * Send IQ stanzas to the server to set an affiliation for
 * the provided JIDs.
 * See: https://xmpp.org/extensions/xep-0045.html#modifymember
 *
 * Prosody doesn't accept multiple JIDs' affiliations
 * being set in one IQ stanza, so as a workaround we send
 * a separate stanza for each JID.
 * Related ticket: https://issues.prosody.im/345
 *
 * @param {AFFILIATIONS[number]} affiliation - The affiliation to be set
 * @param {String|Array<String>} muc_jids - The JID(s) of the MUCs in which the
 *  affiliations need to be set.
 * @param {Record<string, any>} members - A map of jids, affiliations and
 *  optionally reasons. Only those entries with the
 *  same affiliation as being currently set will be considered.
 * @returns {Promise} A promise which resolves and fails depending on the XMPP server response.
 */
export function setAffiliation(affiliation, muc_jids, members) {
    if (!Array.isArray(muc_jids)) {
        muc_jids = [muc_jids];
    }
    members = members.filter((m) => [undefined, affiliation].includes(m.affiliation));
    return Promise.all(muc_jids.flatMap((jid) => members.map((m) => sendAffiliationIQ(affiliation, jid, m))));
}

/**
 * Send an IQ stanza specifying an affiliation change.
 * @param {AFFILIATIONS[number]} affiliation - Affiliation (could also be stored on the member object).
 * @param {string} muc_jid - The JID of the MUC in which the affiliation should be set.
 * @param {Record<string, any>} member - Map containing the member's jid and optionally a reason and affiliation.
 */
function sendAffiliationIQ(affiliation, muc_jid, member) {
    affiliation = member.affiliation || affiliation;
    const iq = stx`
        <iq to="${muc_jid}" type="set" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.MUC_ADMIN}">
                <item affiliation="${affiliation}"
                      ${affiliation !== 'outcast' && member.nick ? Stanza.unsafeXML(`nick="${member.nick}"`) : ''}
                      jid="${member.jid}">
                    ${member.reason ? stx`<reason>${member.reason}</reason>` : ''}
                </item>
            </query>
        </iq>`;
    return api.sendIQ(iq);
}

/**
 * Given two lists of objects with 'jid', 'affiliation' and
 * 'reason' properties, return a new list containing
 * those objects that are new, changed or removed
 * (depending on the 'remove_absentees' boolean).
 *
 * The affiliations for new and changed members stay the
 * same, for removed members, the affiliation is set to 'none'.
 *
 * The 'reason' property is not taken into account when
 * comparing whether affiliations have been changed.
 * @param {boolean} exclude_existing - Indicates whether JIDs from
 *      the new list which are also in the old list
 *      (regardless of affiliation) should be excluded
 *      from the delta. One reason to do this
 *      would be when you want to add a JID only if it
 *      doesn't have *any* existing affiliation at all.
 * @param {boolean} remove_absentees - Indicates whether JIDs
 *      from the old list which are not in the new list
 *      should be considered removed and therefore be
 *      included in the delta with affiliation set
 *      to 'none'.
 * @param {array} new_list - Array containing the new affiliations
 * @param {array} old_list - Array containing the old affiliations
 * @returns {array}
 */
export function computeAffiliationsDelta(exclude_existing, remove_absentees, new_list, old_list) {
    const new_jids = new_list.map((o) => o.jid);
    const old_jids = old_list.map((o) => o.jid);
    // Get the new affiliations
    let delta = new_jids.filter((jid) => !old_jids.includes(jid)).map((jid) => new_list[new_jids.indexOf(jid)]);
    if (!exclude_existing) {
        // Get the changed affiliations
        delta = delta.concat(
            new_list.filter((item) => {
                const idx = old_jids.indexOf(item.jid);
                return idx >= 0 ? item.affiliation !== old_list[idx].affiliation : false;
            }),
        );
    }
    if (remove_absentees) {
        // Get the removed affiliations
        delta = delta.concat(
            old_jids.filter((jid) => !new_jids.includes(jid)).map((jid) => ({ jid, 'affiliation': 'none' })),
        );
    }
    return delta;
}
