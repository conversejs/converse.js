import converse from '../../../shared/api/public.js';
import { StanzaError } from '../../../shared/errors.js';
import { sendRoomIQ } from '../utils.js';
import { fetchConfigForm, fillForm, settingsOf, submitConfigForm } from './utils.js';

const { Stanza, Strophe, stx } = converse.env;

/**
 * What an owner does with a groupchat (XEP-0045 § 10): find out whether it
 * exists before creating it, configure it, and destroy it.
 */
export default {
    /**
     * Whether a groupchat exists, as its service says, asked afresh. A
     * groupchat that's there but won't show itself to us, as a members-only
     * one may not to a non-member, counts as existing. One that hides from us
     * by saying it doesn't exist can't be told from one that doesn't.
     *
     * @method api.rooms.exists
     * @param {string} jid - The JID of the groupchat
     * @returns {Promise<boolean>}
     * @throws {StanzaError} If the answer says nothing about the groupchat,
     *  such as our server's own error when it can't reach the service
     */
    async exists(jid) {
        try {
            await sendRoomIQ(
                stx`<iq to="${jid}" type="get" xmlns="jabber:client"><query xmlns="${Strophe.NS.DISCO_INFO}"/></iq>`,
            );
            return true;
        } catch (e) {
            if (e instanceof StanzaError) {
                if (e.name === 'item-not-found') return false;
                if (e.name === 'forbidden' || e.name === 'registration-required') return true;
            }
            throw e;
        }
    },

    /**
     * Destroys a groupchat we own (XEP-0045 § 10.9). Its occupants are told,
     * with the reason and the groupchat that replaces it, if given.
     *
     * @method api.rooms.destroy
     * @param {string} jid - The JID of the groupchat
     * @param {Object} [options]
     * @param {string} [options.reason] - Why it's destroyed
     * @param {string} [options.new_jid] - The JID of the groupchat that replaces it
     * @returns {Promise<void>}
     * @throws {StanzaError} If the groupchat won't be destroyed, for example by someone who doesn't own it
     */
    async destroy(jid, { reason, new_jid } = {}) {
        await sendRoomIQ(stx`
            <iq to="${jid}" type="set" xmlns="jabber:client">
                <query xmlns="${Strophe.NS.MUC_OWNER}">
                    <destroy ${new_jid ? Stanza.unsafeXML(`jid="${Strophe.xmlescape(new_jid)}"`) : ''}>
                        ${reason ? stx`<reason>${reason}</reason>` : ''}
                    </destroy>
                </query>
            </iq>`);
    },

    /**
     * The "config" namespace groups methods to read and change a groupchat's
     * configuration, which only its owners may do (XEP-0045 § 10.2). Settings
     * are named as the configuration form's fields are, without the
     * "muc#roomconfig_" prefix, such as "membersonly" or "whois".
     *
     * @namespace api.rooms.config
     * @memberOf api.rooms
     */
    config: {
        /**
         * A groupchat's configuration form, and its settings by name.
         * @param {string} jid - The groupchat's JID. We needn't be in it.
         * @returns {Promise<import('../types').RoomConfiguration>}
         * @throws {StanzaError} If the groupchat won't show us its
         *  configuration, as it does only to its owners
         */
        async get(jid) {
            const fields = await fetchConfigForm(jid);
            return { fields, settings: settingsOf(fields) };
        },

        /**
         * Changes the settings asked for, and leaves the others as they are.
         * Every setting is checked against the groupchat's configuration form
         * first, and if any isn't one of its fields, or has a value the field
         * doesn't take, nothing is sent.
         *
         * @param {string} jid - The groupchat's JID
         * @param {Record<string, unknown>} settings - By name, such as
         *  `{ membersonly: true, whois: 'anyone' }`. A yes/no setting takes a
         *  boolean, one that takes several values a list, and null leaves a
         *  setting without a value.
         * @param {Object} [options]
         * @param {boolean} [options.dry_run] - Say what would change, and change nothing
         * @param {boolean} [options.force] - Submit the form even if it changes nothing,
         *  as a groupchat we've just created needs, to be unlocked
         * @returns {Promise<import('../types').RoomConfigurationChange>} What changed
         * @throws {import('./utils.js').RoomSettingsError} If any setting won't do
         *
         * @example
         * const { changes } = await api.rooms.config.set('lounge@conference.example.org', {
         *     membersonly: true,
         *     persistentroom: true,
         * });
         */
        async set(jid, settings, { dry_run = false, force = false } = {}) {
            const { fields, changes } = fillForm(await fetchConfigForm(jid), settings);
            if (!dry_run && (force || changes.length)) await submitConfigForm(jid, fields);
            return { fields, settings: settingsOf(fields), changes };
        },
    },
};
