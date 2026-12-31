import { initStorage } from '../../utils/storage.js';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import MUC from '../../plugins/muc/muc.js';
import OMEMOStore from './store.js';
import { CodedError } from '../../shared/errors.js';
import { unlessDropped } from '../../utils/session.js';
import {
    generateFingerprint,
    getDeviceList,
    getDevices,
    getEncryptedElements,
    handleMessageSendError,
    setDeviceTrust,
    setDeviceTrustForVersion,
    shouldEncrypt,
} from './utils.js';

const { Strophe, stx, u } = converse.env;

/**
 * The last `api.omemo.send` of each chat, which the next one waits for.
 * @type {WeakMap<import('../../shared/chatbox.js').default, Promise<void>>}
 */
const last_sends = new WeakMap();

/**
 * @param {import('../../shared/chatbox.js').default} chat
 * @param {string} plaintext
 * @param {import('strophe.js').Builder[]} extensions
 */
async function encryptAndSend(chat, plaintext, extensions) {
    if (!api.connection.authenticated()) throw notConnectedError();

    let encrypted;
    try {
        // The keys never arrive if the connection drops while we fetch them, and later sends wait for this one.
        encrypted = await unlessDropped(_converse, getEncryptedElements(chat, plaintext || null, extensions));
    } catch (e) {
        // Without a connection we can't fetch keys, which says nothing about the recipients.
        if (!api.connection.authenticated()) throw notConnectedError();

        handleMessageSendError(/** @type {Error} */ (e)); // attaches the error code and re-throws
    }
    if (!encrypted) throw notConnectedError();

    const { elements, eme_ns } = encrypted;
    if (!elements.length) return;

    // `from` is our own full JID (the server stamps/overwrites it
    // regardless); the authenticated identity is the SCE `<from>`
    // affix set during encryption.
    const sent = api.send(stx`
        <message xmlns="jabber:client"
                from="${_converse.session.get('jid')}"
                to="${chat.get('jid')}"
                type="${chat instanceof MUC ? 'groupchat' : 'chat'}"
                id="${u.getUniqueId()}">
            ${elements}
            <encryption xmlns="${Strophe.NS.EME}" namespace="${eme_ns}"/>
            <store xmlns="${Strophe.NS.HINTS}"/>
        </message>`);
    if (!sent) throw notConnectedError();
}

function notConnectedError() {
    return new CodedError('not-connected', 'Message not sent, there is no connection');
}

export default {
    /**
     * The "omemo" namespace groups methods relevant to OMEMO
     * encryption.
     *
     * @namespace _converse.api.omemo
     * @memberOf _converse.api
     */
    omemo: {
        /**
         * Returns the device ID of the current device.
         */
        async getDeviceID() {
            await api.waitUntil('OMEMOInitialized');
            return _converse.state.omemo_store.get('device_id');
        },

        /**
         * Encrypt and send a message to `chat` for every OMEMO version its
         * recipients support, without persisting a Message model. This is the
         * encrypted counterpart of a raw `api.send`.
         *
         * On failure (e.g. no reachable devices, or a presence/server error) the
         * promise rejects with an error that carries a `code`, the same way an
         * encrypted chat-message send fails, so callers can roll back any
         * optimistic state. Awaits the encryption; resolves once the stanza is
         * handed to `api.send`.
         *
         * Legacy OMEMO can only carry text, so without `plaintext` only omemo:2
         * devices are addressed, and nothing is sent if no recipient has one.
         *
         * The messages of a chat are sent in the order of the calls. One that
         * fails doesn't stop those after it.
         *
         * @method _converse.api.omemo.send
         * @param {import('../../shared/chatbox.js').default} chat
         * @param {string} plaintext - the message body (may be empty)
         * @param {import('strophe.js').Builder[]} [extensions] - encrypted SCE `<content>` children
         */
        async send(chat, plaintext, extensions = []) {
            const last_send = last_sends.get(chat) ?? Promise.resolve();
            const send = last_send.then(() => encryptAndSend(chat, plaintext, extensions));
            last_sends.set(
                chat,
                send.catch(() => {}),
            );
            await send;
        },

        /**
         * Whether what's sent to a chat now must be encrypted. If that isn't
         * known yet, it first finds out whether the contact supports OMEMO.
         * @method _converse.api.omemo.isRequired
         * @param {import('../../shared/chatbox.js').default} chat
         * @returns {Promise<boolean>}
         */
        async isRequired(chat) {
            return await shouldEncrypt(chat);
        },

        session: {
            /**
             * @returns {Promise<boolean>} Whether key material was (re)generated
             *      while restoring, i.e. whether the bundle needs (re)publishing.
             */
            async restore() {
                const { state } = _converse;
                if (state.omemo_store === undefined) {
                    const { state } = _converse;
                    const bare_jid = _converse.session.get('bare_jid');
                    const id = `converse.omemosession-${bare_jid}`;
                    state.omemo_store = new OMEMOStore({ id });
                    initStorage(state.omemo_store, id);
                }
                return await state.omemo_store.fetchSession();
            },
        },

        /**
         * The "devicelists" namespace groups methods related to OMEMO device lists
         *
         * @namespace _converse.api.omemo.devicelists
         * @memberOf _converse.api.omemo
         */
        devicelists: {
            /**
             * Returns the {@link DeviceList} for a particular JID.
             * The device list will be created if it doesn't exist already.
             * @method _converse.api.omemo.devicelists.get
             * @param {String} jid - The Jabber ID for which the device list will be returned.
             * @param {boolean} [create=false] - Set to `true` if the device list
             *      should be created if it cannot be found.
             * @param {import('./types').OMEMOVersion} [version] - The OMEMO version.
             *      Defaults to the legacy version.
             */
            async get(jid, create = false, version = Strophe.NS.OMEMO) {
                return await getDeviceList(jid, create, version);
            },
        },

        /**
         * The "devices" namespace groups methods for someone's devices, whichever
         * OMEMO versions they support.
         *
         * @namespace _converse.api.omemo.devices
         * @memberOf _converse.api.omemo
         */
        devices: {
            /**
             * Returns the devices of a JID for every OMEMO version. A device that
             * supports both has two entries, with the same id.
             * @method _converse.api.omemo.devices.get
             * @param {string} jid
             * @returns {Promise<import('./device.js').default[]>}
             */
            async get(jid) {
                await api.waitUntil('OMEMOInitialized');
                return await getDevices(jid);
            },

            /**
             * @namespace _converse.api.omemo.devices.trust
             * @memberOf _converse.api.omemo.devices
             */
            trust: {
                /**
                 * Sets how far a device is trusted, for every OMEMO version it
                 * supports, or for only one of them. In that case, an entry for the
                 * other version that has no fingerprint to show is kept in step.
                 * @method _converse.api.omemo.devices.trust.set
                 * @param {string} jid
                 * @param {string|number} device_id
                 * @param {import('./types').DeviceTrust} trust
                 * @param {import('./types').OMEMOVersion} [version] - Defaults to every version
                 * @returns {Promise<import('./device.js').default[]>} The device's
                 *      entries, or none if there's no such device
                 */
                async set(jid, device_id, trust, version) {
                    // The lists can be there, and be shown, while the rest of OMEMO couldn't be
                    // initialized. The user's choice must not get lost then.
                    if (version && _converse.state.devicelists_v2) {
                        return setDeviceTrustForVersion(jid, device_id, trust, version);
                    }
                    await api.waitUntil('OMEMOInitialized');
                    return version
                        ? setDeviceTrustForVersion(jid, device_id, trust, version)
                        : await setDeviceTrust(jid, device_id, trust);
                },
            },
        },

        /**
         * The "bundle" namespace groups methods relevant to the user's OMEMO bundle.
         * @namespace _converse.api.omemo.bundle
         * @memberOf _converse.api.omemo
         */
        bundle: {
            /**
             * Lets you generate a new OMEMO device bundle
             *
             * @method _converse.api.omemo.bundle.generate
             * @returns {promise} Promise which resolves once we have a result from the server.
             */
            async generate() {
                await api.waitUntil('OMEMOInitialized');
                // Remove current device
                const bare_jid = _converse.session.get('bare_jid');
                const devicelist = await api.omemo.devicelists.get(bare_jid);

                const { omemo_store } = _converse.state;
                const device_id = omemo_store.get('device_id');
                if (device_id) {
                    const device = devicelist.devices.get(device_id);
                    omemo_store.unset(device_id);
                    if (device) {
                        await new Promise((done) => device.destroy({ 'success': done, 'error': done }));
                    }
                    devicelist.devices.trigger('remove');
                }

                // Generate new device bundle and publish
                // We'll need to create new sessions (i.e. send out new PreKeyWhisperMessage) when sending messages
                // See: https://xmpp.org/extensions/attic/xep-0384-0.3.0.html#usecases-announcing
                await omemo_store.generateBundle();
                await omemo_store.removeAllSessions();
                await omemo_store.publishBundle();
                await devicelist.publishDevices();

                const device = devicelist.devices.get(omemo_store.get('device_id'));
                return generateFingerprint(device);
            },
        },
    },
};
