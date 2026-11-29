/**
 * @typedef {import('../types').MemberListItem} MemberListItem
 */
import { fetchAffiliationLists, getAffiliationList, grantAffiliations, setAffiliations } from './utils.js';

export default {
    /**
     * The "affiliations" namespace groups methods relevant to setting and
     * getting MUC affiliations.
     *
     * @namespace api.rooms.affiliations
     * @memberOf api.rooms
     */
    affiliations: {
        /**
         * Set the given affiliation for the given JIDs in the specified MUCs
         * @param {String|Array<String>} muc_jids - The JIDs of the MUCs in
         *  which the affiliation should be set.
         * @param {import('../types').AffiliationChange[]} users - An array of objects representing users
         *  for whom the affiliation is to be set.
         * @returns {Promise}
         *
         * @example
         *  api.rooms.affiliations.set(
         *      [
         *          'muc1@muc.example.org',
         *          'muc2@muc.example.org'
         *      ], [
         *          {
         *              'jid': 'user@example.org',
         *              'affiliation': 'member',
         *              'reason': "You're one of us now!"
         *          }
         *      ]
         *  )
         */
        set(muc_jids, users) {
            users = !Array.isArray(users) ? [users] : users;
            muc_jids = !Array.isArray(muc_jids) ? [muc_jids] : muc_jids;
            return setAffiliations(muc_jids, users);
        },

        /**
         * Returns an array of {@link MemberListItem} objects, representing occupants
         * that have the given affiliation.
         * @typedef {("admin"|"owner"|"member")} NonOutcastAffiliation
         * @param {NonOutcastAffiliation} affiliation
         * @param {string} jid - The JID of the MUC for which the affiliation list should be fetched
         * @returns {Promise<MemberListItem[]|Error>}
         */
        get(affiliation, jid) {
            return getAffiliationList(affiliation, jid);
        },

        /**
         * A groupchat's affiliation lists, as bare JIDs, as far as we may see
         * them: an admin sees the members and outcasts, an owner the owners
         * and admins too. A list we may not see is left out.
         * @param {string} jid - The groupchat's JID
         * @returns {Promise<import('../types').AffiliationLists>}
         */
        fetch(jid) {
            return fetchAffiliationLists(jid);
        },

        /**
         * Gives JIDs the affiliations they're listed under, but only where
         * that takes nothing away: a JID may be promoted, and one with no
         * affiliation banned, but nobody is demoted, nobody with an
         * affiliation is banned, and a ban is lifted only for a JID in
         * `unban`. Any other JID keeps its affiliation, and is reported as kept.
         * A banned JID in `unban` that isn't listed is left with none.
         * @param {string} jid - The groupchat's JID
         * @param {import('../types').AffiliationLists} affiliations - Bare JIDs by affiliation
         * @param {Object} [options]
         * @param {string[]} [options.unban] - The bare JIDs whose ban may be lifted
         * @param {boolean} [options.dry_run] - Say what would change, and change nothing
         * @returns {Promise<import('../types').AffiliationGrants>}
         *
         * @example
         * const { granted, kept } = await api.rooms.affiliations.grant('lounge@conference.example.org', {
         *     member: ['juliet@capulet.lit', 'romeo@montague.lit'],
         * });
         */
        grant(jid, affiliations, options) {
            return grantAffiliations(jid, affiliations, options);
        },
    },
};
