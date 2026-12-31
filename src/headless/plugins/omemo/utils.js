import sizzle from '#sizzle';
import log from '@converse/log';
import { getOpenPromise } from '@converse/openpromise';
import { Model } from '@converse/skeletor';
import converse from '../../shared/api/public.js';
import _converse from '../../shared/_converse.js';
import { constants, errors } from '../../shared/index.js';
import { initStorage } from '../../utils/storage.js';
import { unlessDropped } from '../../utils/session.js';
import api from '../../shared/api/index.js';
import MUC from '../../plugins/muc/muc.js';
import { getCrypto } from './crypto.js';
import { KEY_ALGO, SEND_ERROR, TAG_LENGTH, UNDECIDED, UNTRUSTED } from './constants.js';
import DeviceLists from './devicelists.js';
import { VersionedOMEMOStore } from './versioned-store.js';
import { encryptSCE, decryptSCE } from './sce.js';

const { u, Strophe, stx, Stanza } = converse.env;
const { arrayBufferToHex, base64ToArrayBuffer } = u;

// Affiliations whose members are valid recipients of OMEMO-encrypted MUC
// messages (XEP-0384 §MUC). Excludes `outcast` (banned) and `none`.
const OMEMO_MUC_AFFILIATIONS = ['member', 'admin', 'owner'];

/**
 * Returns a VersionedOMEMOStore proxy for the given OMEMO version.
 *
 * The proxy implements the subset of libomemo's `OMEMOStore` interface that
 * `SessionCipher` and `SessionBuilder` actually exercise at runtime (the
 * crypto/session methods); the interface's raw key-value members
 * (`store`/`put`/`get`/`remove`) are part of the reference `InMemoryStore` and
 * are never called on a consumer store, so we present the proxy as an
 * `OMEMOStore` here.
 * @param {import('./types').OMEMOVersion} version
 * @returns {import('libomemo.js').OMEMOStore}
 */
export function getVersionedStore(version) {
    return /** @type {import('libomemo.js').OMEMOStore} */ (
        /** @type {unknown} */ (new VersionedOMEMOStore(_converse.state.omemo_store, version))
    );
}

/**
 * @param {Element} stanza
 */
async function updateDevicesFromStanza(stanza) {
    // Detect which version's devicelist was pushed
    let items_el = sizzle(`items[node="${Strophe.NS.OMEMO_DEVICELIST}"]`, stanza).pop();
    let version = Strophe.NS.OMEMO;

    if (!items_el) {
        items_el = sizzle(`items[node="${Strophe.NS.OMEMO2_DEVICELIST}"]`, stanza).pop();
        if (!items_el) return;
        version = Strophe.NS.OMEMO2;
    }

    let device_ids;
    if (version === Strophe.NS.OMEMO2) {
        const sel = `item devices[xmlns="${Strophe.NS.OMEMO2}"] device`;
        device_ids = sizzle(sel, items_el).map((d) => d.getAttribute('id'));
    } else {
        const sel = `item list[xmlns="${Strophe.NS.OMEMO}"] device`;
        device_ids = sizzle(sel, items_el).map((d) => d.getAttribute('id'));
    }

    const jid = stanza.getAttribute('from');
    const devicelist = await api.omemo.devicelists.get(jid, true, version);
    await devicelist.updateDevices(device_ids);

    const bare_jid = _converse.session.get('bare_jid');
    if (u.isSameBareJID(bare_jid, jid)) {
        // Make sure our own device is on the list
        // (i.e. if it was removed, add it again).
        devicelist.publishCurrentDevice(device_ids);
    }
}

/**
 * @param {Element} stanza
 */
async function updateBundleFromStanza(stanza) {
    const items_el = sizzle(`items`, stanza).pop();
    if (!items_el) return;

    const node = items_el.getAttribute('node');
    const item_el = sizzle(`item`, items_el).pop();
    let version, device_id;

    if (node === Strophe.NS.OMEMO2_BUNDLES) {
        // omemo:2: a single bundles node; the device id is the item id.
        version = Strophe.NS.OMEMO2;
        device_id = item_el?.getAttribute('id');
    } else if (node.startsWith(Strophe.NS.OMEMO_BUNDLES + ':')) {
        // legacy 0.3.0: a per-device node, device id is the node suffix.
        version = Strophe.NS.OMEMO;
        device_id = node.slice(Strophe.NS.OMEMO_BUNDLES.length + 1);
    } else {
        return;
    }
    if (!device_id) return;

    const jid = stanza.getAttribute('from');
    const bundle_el = sizzle(`bundle`, item_el).pop();
    const devicelist = await api.omemo.devicelists.get(jid, true, version);
    const device = await devicelist.ensureDevice(device_id);

    const bundle = version === Strophe.NS.OMEMO2 ? u.omemo.parseBundleV2(bundle_el) : u.omemo.parseBundle(bundle_el);
    // A push without a parseable <bundle> (malformed or emptied item) yields
    // null; don't overwrite a previously cached good bundle with it.
    if (bundle) device.save({ bundle });
}

/**
 * @param {Element} message
 */
async function handlePEPPush(message) {
    try {
        if (sizzle(`event[xmlns="${Strophe.NS.PUBSUB}#event"]`, message).length) {
            await api.waitUntil('OMEMOInitialized');
            await updateDevicesFromStanza(message);
            await updateBundleFromStanza(message);
        }
    } catch (e) {
        log.error(e);
    }
}

/**
 * Register a pubsub handler for devices pushed from other connected clients
 */
export function registerPEPPushHandler() {
    api.connection.get().addHandler(
        /** @param {Element} message */
        (message) => {
            handlePEPPush(message);
            return true;
        },
        null,
        'message',
    );
}

/**
 * @param {DeviceLists} collection
 * @returns {Promise<boolean>} Whether that succeeded
 */
function readFromStorage(collection) {
    return new Promise((resolve) => {
        collection.fetch({
            success: () => resolve(true),
            error: (_m, e) => {
                log.error(e);
                resolve(false);
            },
        });
    });
}

/**
 * Fetches or publishes our own device lists again, if that failed before.
 */
async function recoverOwnDeviceLists() {
    const bare_jid = _converse.session.get('bare_jid');
    const { devicelists, devicelists_v2 } = _converse.state;
    const [legacy, v2] = [devicelists, devicelists_v2].map(async (lists) => lists?.get(bare_jid)?.recover());
    // As in `fetchDeviceLists`, only the legacy list is waited for.
    v2.catch((e) => log.error(e));
    await legacy;
}

/**
 * @returns {Promise<boolean>} Whether the device lists we know of could be read from storage
 */
async function fetchDeviceLists() {
    const bare_jid = _converse.session.get('bare_jid');

    // Both are there before either is read, since a device list looks in the other one.
    const devicelists = new DeviceLists();
    initStorage(devicelists, `converse.devicelists-${bare_jid}`);
    const devicelists_v2 = new DeviceLists();
    initStorage(devicelists_v2, `converse.devicelists-v2-${bare_jid}`);
    Object.assign(_converse.state, { devicelists, devicelists_v2 });
    const were_read = await Promise.all([devicelists, devicelists_v2].map(readFromStorage));

    // Ensure our own legacy device list exists (creates + publishes if needed).
    // This is awaited (unlike the v2 fetch below) because OMEMO initialization
    // depends on it: by the time `session.restore` runs and `OMEMOInitialized`
    // fires, our own device must already be present in (and published to) the
    // legacy device list, otherwise consumers race against `publishCurrentDevice`.
    await api.omemo.devicelists.get(bare_jid, true);
    // Start v2 device list initialization without blocking legacy OMEMO setup.
    // The v2 PEP fetch can take time and failing it (e.g. on servers that don't
    // support omemo:2) must not prevent the legacy path from working.
    api.omemo.devicelists.get(bare_jid, true, Strophe.NS.OMEMO2).catch((e) => log.error(e));
    return were_read.every(Boolean);
}

/**
 * Loads (and caches on `_converse.state`) the persistent store that remembers
 * whether OMEMO encryption was last enabled or disabled for a given chat.
 *
 * Unlike the chatbox itself (which is removed from storage when the chat is
 * closed), this store persists across chat-close and re-login.
 * @returns {Promise<Model<{id: string}>>}
 */
async function fetchOMEMOActiveStates() {
    if (_converse.state.omemo_active_states) {
        return _converse.state.omemo_active_states;
    }
    const bare_jid = _converse.session.get('bare_jid');
    const id = `converse.omemo-active-states-${bare_jid}`;
    const model = new Model({ id });
    initStorage(model, id);
    await new Promise((resolve) => model.fetch({ success: resolve, error: resolve }));
    // Another chat may have loaded it in the meantime, and there must be only one to save to.
    _converse.state.omemo_active_states ??= model;
    return _converse.state.omemo_active_states;
}

/**
 * Returns the remembered OMEMO active state for a chat, or `undefined` if the
 * user has never made an explicit choice for it.
 * @param {string} jid
 * @returns {boolean|undefined}
 */
export function getOMEMOActiveState(jid) {
    return /** @type {boolean|undefined} */ (_converse.state.omemo_active_states?.get(jid));
}

/**
 * Persists the user's explicit choice to enable/disable OMEMO for a chat, so
 * that it's remembered the next time the chat is opened.
 * @param {string} jid
 * @param {boolean} active
 */
export function setOMEMOActiveState(jid, active) {
    _converse.state.omemo_active_states?.save({ [jid]: active });
}

/**
 * Copies the distrust of a device in one OMEMO version to its undecided entry in the other.
 *
 * Before Converse 15, a distrusted device that added a version got a new, undecided
 * entry for it, and with that messages. This is done only once, so that the user
 * can still set the trust of each version separately.
 * @param {boolean} lists_were_read - Whether the device lists could be read from storage
 */
async function copyDistrust(lists_were_read) {
    const { devicelists, devicelists_v2, omemo_store } = _converse.state;
    if (omemo_store.get('distrust_copied')) return;

    try {
        const lists = [...devicelists.models, ...devicelists_v2.models];
        const loaded = await Promise.all(lists.map((list) => list.loaded));
        const copies = lists.flatMap((list) =>
            list.devices
                .filter((d) => d.get('trusted') === UNTRUSTED)
                .map((d) => list.other_list?.devices.get(d.get('id')))
                .filter((d) => d?.get('trusted') === UNDECIDED),
        );
        await Promise.all(copies.map((d) => d.save({ trusted: UNTRUSTED }, { promise: true })));
        // Not if anything couldn't be read or stored, so that the next login gets another chance.
        if (lists_were_read && loaded.every(Boolean)) omemo_store.save({ distrust_copied: true });
    } catch (e) {
        log.error(e);
    }
}

/**
 * Resolves once OMEMO couldn't be set up although we're connected.
 * It's made anew for the next attempt.
 */
let setup_failed = getOpenPromise();

/**
 * The latest attempt to set up OMEMO.
 * @type {Promise<void>|undefined}
 */
let setup;

/**
 * @param {boolean} reconnecting
 */
export async function initOMEMO(reconnecting) {
    if (!_converse.state.config.get('trusted') || api.settings.get('clear_cache_on_logout')) {
        if (!reconnecting) {
            log.warn(
                'Not initializing OMEMO, since this browser is not trusted or clear_cache_on_logout is set to true',
            );
        }
        return;
    }
    // An attempt that the drop interrupted may still be winding down.
    setup = reconnecting ? Promise.resolve(setup).then(resumeOMEMO) : setUpOMEMO();
    await setup;
}

async function resumeOMEMO() {
    // The connection may have dropped again in the meantime.
    if (!api.connection.authenticated()) return;

    if (_converse.promises.OMEMOInitialized.isPending) {
        await setUpOMEMO(true);
    } else {
        try {
            await recoverOwnDeviceLists();
            const { omemo_store } = _converse.state;
            if (omemo_store && !omemo_store.get('bundle_published')) await omemo_store.publishBundle();
        } catch (e) {
            log.error(e);
        }
    }
}

/**
 * Forgets how the setup went, since the next session may be someone else's.
 */
export function resetSetup() {
    setup = undefined;
    setup_failed = getOpenPromise();
}

/**
 * Waits until OMEMO is initialized, and throws if it couldn't be. After a
 * dropped connection it keeps waiting, since we try again once reconnected.
 */
async function waitUntilSetUp() {
    const failed = setup_failed.then(() => true);
    if (await Promise.race([api.waitUntil('OMEMOInitialized').then(() => false), failed])) {
        throw new errors.CodedError(SEND_ERROR.ENCRYPT_FAILED, 'OMEMO could not be initialized');
    }
}

/**
 * @param {boolean} [is_retry=false]
 */
async function setUpOMEMO(is_retry = false) {
    if (setup_failed.isResolved) setup_failed = getOpenPromise();
    try {
        let lists_were_read = false;
        if (is_retry && _converse.state.devicelists_v2) {
            await recoverOwnDeviceLists();
        } else {
            lists_were_read = await fetchDeviceLists();
        }
        await fetchOMEMOActiveStates();
        const bundle_changed = await api.omemo.session.restore();
        await copyDistrust(lists_were_read);

        // The bundle is persistent PubSub data, so we only (re)publish it when it
        // changed or when we haven't confirmed the current one reached the server.
        // `bundle_published` is persisted and set only after a successful publish.
        // Unlike a resumed-session check, it also handles a session established
        // out-of-band (e.g. a BOSH prebind) whose bundle was never published, and
        // it recovers from a failed publish. Prekey consumption republishes on its
        // own, see `decryptPrekeyWhisperMessage`.
        const { omemo_store } = _converse.state;
        if (bundle_changed || !omemo_store.get('bundle_published')) {
            await omemo_store.publishBundle();
        }
    } catch (e) {
        log.error('Could not initialize OMEMO support');
        log.error(e);
        if (api.connection.authenticated()) setup_failed.resolve(undefined);
        return;
    }
    /**
     * Triggered once OMEMO support has been initialized
     * @event _converse#OMEMOInitialized
     * @example _converse.api.listen.on('OMEMOInitialized', () => { ... });
     */
    api.trigger('OMEMOInitialized');
}

/**
 * @param {String} jid - The Jabber ID for which the device list will be returned.
 * @param {boolean} [create=false] - Set to `true` if the device list should be
 *      created if it cannot be found.
 * @param {import('./types').OMEMOVersion} [version] - Defaults to legacy version.
 */
export async function getDeviceList(jid, create = false, version = Strophe.NS.OMEMO) {
    const collection = version === Strophe.NS.OMEMO2 ? _converse.state.devicelists_v2 : _converse.state.devicelists;

    const list = collection.get(jid) || (create ? collection.create({ jid, version }) : null);
    await list?.initialized;
    return list;
}

/**
 * Returns the devices of a JID for every OMEMO version. A device that supports
 * both has two entries, with the same id.
 *
 * We ask the server for a device list only once, and wait for a pubsub
 * notification to learn of any change. Someone who had published no devices yet
 * keeps an empty list, since the server sends no notifications without a presence
 * subscription, so an empty list is asked for again.
 *
 * If one version's list can't be fetched, the devices of the other are still returned.
 * @param {string} jid
 * @returns {Promise<import('./device.js').default[]>}
 */
export async function getDevices(jid) {
    const devices = await Promise.all(
        [Strophe.NS.OMEMO, Strophe.NS.OMEMO2].map(async (version) => {
            try {
                const known_list = await getDeviceList(jid, false, version);
                if (known_list && !known_list.devices.length) await known_list.fetchDevices(true);
                const list = known_list ?? (await getDeviceList(jid, true, version));
                return list.devices.models;
            } catch (e) {
                log.error(e);
                return [];
            }
        }),
    );
    return devices.flat();
}

/**
 * Sets how far a device is trusted for one OMEMO version.
 *
 * If the device has an entry for the other version that the user can't have been shown,
 * for lack of a fingerprint, that one follows. Otherwise it could give the device messages
 * that the user doesn't want it to get, or keep them from it, without the user knowing.
 * It's never set to trusted, since its key hasn't been seen.
 * @param {string} jid
 * @param {string|number} device_id
 * @param {import('./types').DeviceTrust} trust
 * @param {import('./types').OMEMOVersion} version
 * @returns {import('./device.js').default[]} The entry, or none if there's no such device
 */
export function setDeviceTrustForVersion(jid, device_id, trust, version) {
    const { devicelists, devicelists_v2 } = _converse.state;
    const is_v2 = version === Strophe.NS.OMEMO2;
    const [device, other] = (is_v2 ? [devicelists_v2, devicelists] : [devicelists, devicelists_v2]).map((lists) =>
        lists.get(jid)?.devices.get(String(device_id)),
    );
    if (!device) return [];

    device.save('trusted', trust);
    if (trust === UNTRUSTED) {
        if (other?.get('trusted') === UNDECIDED && !other.get('bundle')?.fingerprint) other.save('trusted', UNTRUSTED);
    } else if (other?.get('trusted') === UNTRUSTED && !other.get('bundle')) {
        // Not if only the fingerprint is missing: a new bundle has none until it's shown,
        // so a device could get its distrust lifted by publishing one.
        other.save('trusted', UNDECIDED);
    }
    return [device];
}

/**
 * Sets how far a device is trusted, for every OMEMO version it supports.
 *
 * The entries we know of are changed at once, since asking the server for more
 * can take a while, and an untrusted device must not get messages meanwhile.
 * @param {string} jid
 * @param {string|number} device_id
 * @param {import('./types').DeviceTrust} trust
 * @returns {Promise<import('./device.js').default[]>} The device's entries, or none if there's no such device
 */
export async function setDeviceTrust(jid, device_id, trust) {
    /** @param {import('./device.js').default} d */
    const isMatch = (d) => String(d.get('id')) === String(device_id);
    const { devicelists, devicelists_v2 } = _converse.state;
    const known = [devicelists, devicelists_v2].flatMap((lists) => lists.get(jid)?.devices.filter(isMatch) ?? []);
    known.forEach((d) => d.save('trusted', trust));

    // The known ones aren't saved again, since the user may have changed their trust meanwhile.
    const devices = (await getDevices(jid)).filter(isMatch);
    devices.filter((d) => !known.includes(d)).forEach((d) => d.save('trusted', trust));
    return devices;
}

/**
 * @param {import('./device.js').default} device
 */
export async function generateFingerprint(device) {
    if (device.get('bundle')?.fingerprint) {
        return;
    }
    const bundle = await device.getBundle();
    const raw = base64ToArrayBuffer(bundle['identity_key']);
    // For legacy (33-byte Curve25519), strip the leading 0x05 encoding byte
    // so the display fingerprint is always the 64-char (32-byte) key hex.
    // For v2 (32-byte Ed25519), the key has no leading byte.
    const fp_buf = device.isV2 && device.isV2() ? raw : raw.slice(1);
    bundle['fingerprint'] = arrayBufferToHex(fp_buf);
    device.save('bundle', bundle);
    device.trigger('change:bundle'); // Doesn't get triggered automatically due to pass-by-reference
}

/**
 * Attaches a stable error code to a failed encrypted send and re-throws it, so
 * the send pipeline aborts and the caller gets a coded rejection. Headless holds
 * no user-facing text: each client maps the code to its own words.
 *
 * Encryption stays on, also if the keys couldn't be fetched: the next message is
 * then refused as well, rather than sent unencrypted without the user's say.
 * @param {Error|errors.IQError|errors.CodedError} e
 * @returns {never}
 */
export function handleMessageSendError(e) {
    // A value that isn't an Error can't carry a code, so it's wrapped to get one.
    const coded = /** @type {Error & {code?: string, can_send_unencrypted?: boolean}} */ (
        e instanceof Error ? e : new errors.CodedError(SEND_ERROR.ENCRYPT_FAILED, String(e))
    );
    // The message was encrypted, so the client may offer to send it without encryption.
    coded.can_send_unencrypted = true;
    if (e instanceof errors.IQError) {
        if (sizzle(`presence-subscription-required[xmlns="${Strophe.NS.PUBSUB_ERROR}"]`, e.iq).length) {
            coded.code = SEND_ERROR.SUBSCRIPTION_REQUIRED;
        } else if (sizzle(`remote-server-not-found[xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"]`, e.iq).length) {
            coded.code = SEND_ERROR.REMOTE_SERVER_NOT_FOUND;
        } else {
            coded.code = SEND_ERROR.KEY_FETCH_FAILED;
        }
    } else if (!(e instanceof errors.CodedError)) {
        // Anything else is an unexpected encryption failure. A CodedError was classified where it was thrown.
        coded.code = SEND_ERROR.ENCRYPT_FAILED;
    }
    throw coded;
}

/**
 * Sends a failed encrypted message again in the clear. Listens for the
 * `resendFailedMessageUnencrypted` hook, which the client calls only after the
 * user has agreed to send the message unencrypted.
 * @param {import('../../shared/chatbox.js').default} chat
 * @param {{message: import('../../shared/message.js').default, handled: boolean}} data
 */
export async function resendFailedMessageUnencrypted(chat, data) {
    const { message } = data;
    if (!message.get('send_can_send_unencrypted')) return data;
    try {
        await chat.resendFailedMessage(message, {
            is_encrypted: false,
            body: message.get('plaintext') ?? message.get('body'),
            plaintext: undefined,
        });
    } catch (e) {
        // This attempt didn't encrypt, so its failure says nothing about encryption.
        // The message is encrypted again, and its encryption still fails.
        message.save('send_can_send_unencrypted', true);
        throw e;
    }
    return { ...data, handled: true };
}

/**
 * Returns the device collection for a contact and OMEMO version.
 * Doesn't throw on any failure, instead logs and returns an empty collection.
 * @param {string} jid
 * @param {import('./types').OMEMOVersion} [version]
 * @returns {Promise<import('./devices.js').default>}
 */
export async function getDevicesForContact(jid, version = Strophe.NS.OMEMO) {
    await api.waitUntil('OMEMOInitialized');
    try {
        const devicelist = await api.omemo.devicelists.get(jid, true, version);
        await devicelist.fetchDevices();
        // Only force a re-fetch when the previous attempt actually failed (timeout or error).
        if (devicelist.devices.length === 0 && devicelist.lastFetchFailed) {
            await devicelist.fetchDevices(true);
        }
        return devicelist.devices;
    } catch (e) {
        log.error(e);
        return new _converse.exports.Devices(null, { version });
    }
}

/**
 * @param {string} jid
 * @param {number} id
 * @param {import('./types').OMEMOVersion} [version]
 * @returns {Promise<import('libomemo.js').SessionCipher>}
 */
export async function getSessionCipher(jid, id, version = Strophe.NS.OMEMO) {
    const { OMEMOAddress, SessionCipher } = await getCrypto();
    const address = new OMEMOAddress(jid, id);
    const store = getVersionedStore(version);
    return new SessionCipher(store, address, version);
}

/**
 * @param {ArrayBuffer} key_and_tag
 * @param {import('./device').default} device
 * @param {import('./types').OMEMOVersion} [version]
 */
async function encryptKey(key_and_tag, device, version = Strophe.NS.OMEMO) {
    const session_cipher = await getSessionCipher(device.get('jid'), Number(device.get('id')), version);
    const payload = await session_cipher.encrypt(key_and_tag);
    return { payload, device };
}

/**
 * @param {import('./device').default} device
 * @param {import('./types').OMEMOVersion} [version]
 */
async function buildSession(device, version = Strophe.NS.OMEMO) {
    const { OMEMOAddress, SessionBuilder } = await getCrypto();
    const address = new OMEMOAddress(device.get('jid'), device.get('id'));
    const store = getVersionedStore(version);
    const sessionBuilder = new SessionBuilder(store, address, version);
    const prekey = device.getRandomPreKey();
    const bundle = await device.getBundle();
    const device_id = device.get('id');

    return sessionBuilder.processPreKey({
        registrationId: typeof device_id === 'string' ? parseInt(device_id, 10) : device_id,
        identityKey: base64ToArrayBuffer(bundle.identity_key),
        signedPreKey: {
            keyId: bundle.signed_prekey.id, // <Number>
            publicKey: base64ToArrayBuffer(bundle.signed_prekey.public_key),
            signature: base64ToArrayBuffer(bundle.signed_prekey.signature),
        },
        preKey: {
            keyId: prekey.id, // <Number>
            publicKey: base64ToArrayBuffer(prekey.key),
        },
    });
}

/**
 * @param {import('./device').default} device
 * @param {import('./types').OMEMOVersion} [version]
 */
export async function getSession(device, version = Strophe.NS.OMEMO) {
    const { OMEMOAddress } = await getCrypto();
    const address = new OMEMOAddress(device.get('jid'), device.get('id'));
    const store = getVersionedStore(version);
    const session = await store.loadSession(address.toString());
    if (session) {
        return session;
    } else if (!device.get('bundle')) {
        log.error(`Could not build an OMEMO session for device ${device.get('id')} because we don't have its bundle`);
        return null;
    } else {
        try {
            return await buildSession(device, version);
        } catch (e) {
            log.error(`Could not build an OMEMO session for device ${device.get('id')}`);
            log.error(e);
            return null;
        }
    }
}

/**
 * OMEMO in a MUC requires that real JIDs are visible (non-anonymous) and that
 * the membership is restricted (members-only). This is the single source of
 * truth for that rule.
 * @param {MUC} chatroom
 */
function isOMEMOMUCEligible(chatroom) {
    return !!(chatroom.features.get('nonanonymous') && chatroom.features.get('membersonly'));
}

/**
 * A bundle-fetch error is "actionable" when it tells the user something they
 * can fix and applies to the whole contact/server rather than a single stale
 * device: presence-subscription-required or remote-server-not-found. These must
 * abort the send and carry their code; any other (benign) per-device failure is
 * dropped silently so it only loses that one device.
 * @param {unknown} e
 * @returns {boolean}
 */
function isActionableBundleError(e) {
    return (
        e instanceof errors.IQError &&
        sizzle(
            `presence-subscription-required[xmlns="${Strophe.NS.PUBSUB_ERROR}"], ` +
                `remote-server-not-found[xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"]`,
            e.iq,
        ).length > 0
    );
}

/**
 * A device's identity for routing is the (bare JID, id) pair: device ids are
 * unique only per user, so the JID is needed to disambiguate.
 * @param {import('./device.js').default} device
 * @returns {string}
 */
function getDeviceKey(device) {
    return `${Strophe.getBareJidFromJid(device.get('jid')).toLowerCase()}/${device.get('id')}`;
}

/**
 * Returns the legacy entries of those devices that list omemo:2 without having a
 * bundle for it, for example because their server refused it.
 *
 * This must not become a way around the checks on a device's omemo:2 keys. Trust
 * and identity keys are stored per version, so the legacy entry doesn't know about
 * them. We therefore leave out a device if the user distrusts it, if its omemo:2
 * bundle was rejected, or if we've already seen its omemo:2 identity key.
 * @param {import('./device.js').default[]} unreachable_v2_devices
 * @param {import('./device.js').default[]} legacy_devices
 * @returns {Promise<import('./device.js').default[]>}
 */
async function getLegacyFallbackDevices(unreachable_v2_devices, legacy_devices) {
    const { OMEMOAddress } = await getCrypto();
    const store = new VersionedOMEMOStore(_converse.state.omemo_store, Strophe.NS.OMEMO2);
    const keys = new Set(
        unreachable_v2_devices
            .filter(
                (d) =>
                    d.get('trusted') !== UNTRUSTED &&
                    !d.get('bundle') &&
                    !store.hasIdentity(new OMEMOAddress(d.get('jid'), d.get('id')).toString()),
            )
            .map(getDeviceKey),
    );
    return legacy_devices.filter((d) => keys.has(getDeviceKey(d)) && canEncryptTo(d));
}

/**
 * Collects the set of recipient devices for a given chatbox, split by OMEMO
 * version.  Deduplicates across versions (by device id) so each physical
 * device is addressed exactly once. V2 is preferred when both versions are present,
 * unless the device has no v2 bundle (see {@link getLegacyFallbackDevices}).
 *
 * `legacy_only` is whether none of the recipients (besides ourselves) lists a v2
 * device, regardless of whether we can reach it.
 *
 * `error` is set if none of the recipients' devices can be encrypted to, for callers that
 * send something the recipients must be able to read (see {@link getRecipientDevices}).
 * @param {import('../../shared/chatbox.js').default} chatbox
 * @returns {Promise<{
 *      legacy: import('./device.js').default[],
 *      v2: import('./device.js').default[],
 *      legacy_only: boolean,
 *      error?: Error
 * }>}
 */
async function getBundlesAndBuildSessions(chatbox) {
    let legacy_devices = [];
    let v2_devices = [];
    // Our own devices only count as recipients if there's nobody else, as in a chat
    // with ourselves or a groupchat without other members.
    let only_ourselves = false;

    const own_jid = _converse.session.get('bare_jid').toLowerCase();
    /** @param {string} jid */
    const isOwnJID = (jid) => Strophe.getBareJidFromJid(jid).toLowerCase() === own_jid;

    if (chatbox instanceof MUC) {
        // Defense-in-depth: OMEMO activation is already gated on this upstream
        // (checkOMEMOSupported), but a room can flip to anonymous mid-session.
        if (!isOMEMOMUCEligible(chatbox)) {
            throw new errors.CodedError(
                SEND_ERROR.GROUPCHAT_NOT_ELIGIBLE,
                'Cannot use OMEMO in this groupchat: it must be non-anonymous and members-only',
            );
        }
        // Restrict recipients to the member/admin/owner affiliation lists, per
        // XEP-0384 §MUC: the real JIDs of those three lists are the union of
        // OMEMO recipients. This excludes `outcast` (banned) and `none`
        // occupants, so encrypted key material is never addressed to a user who
        // has been removed from the room.
        //
        // Our own devices are included here via the self-occupant (it carries
        // our real JID and an eligible affiliation in a non-anonymous,
        // members-only room); the our_id filter below then drops the sending
        // device, exactly as the 1:1 branch does.
        const members = chatbox.occupants.filter(
            /** @param {import('../../plugins/muc/occupant').default} o */
            (o) => OMEMO_MUC_AFFILIATIONS.includes(o.get('affiliation')),
        );
        const occupants = members.filter((o) => o.get('jid'));
        // A member whose JID we don't know can't be reached, but is still a recipient
        only_ourselves = members.every((o) => (o.get('jid') ? isOwnJID(o.get('jid')) : o.get('is_self')));
        const [legacy_cols, v2_cols] = await Promise.all([
            Promise.all(occupants.map((o) => getDevicesForContact(o.get('jid'), Strophe.NS.OMEMO))),
            Promise.all(occupants.map((o) => getDevicesForContact(o.get('jid'), Strophe.NS.OMEMO2))),
        ]);
        legacy_devices = legacy_cols.flatMap((c) => c.models);
        v2_devices = v2_cols.flatMap((c) => c.models);
    } else if (chatbox.get('type') === constants.PRIVATE_CHAT_TYPE) {
        const contact_jid = chatbox.get('jid');
        const bare_jid = _converse.session.get('bare_jid');

        // Fetch the contact's devices for both versions in parallel (same
        // server, different PEP node), so v2 activates deterministically rather
        // than only when the contact's v2 devicelist happens to already be
        // cached (e.g. from a PEP push). An empty v2 list just means the contact
        // doesn't support omemo:2, in which case we fall back to legacy.
        const [their_legacy, their_v2] = await Promise.all([
            getDevicesForContact(contact_jid, Strophe.NS.OMEMO),
            getDevicesForContact(contact_jid, Strophe.NS.OMEMO2),
        ]);

        // Our own device lists are populated at init, so a cached lookup suffices.
        const [own_legacy_list, own_v2_list] = await Promise.all([
            api.omemo.devicelists.get(bare_jid, false, Strophe.NS.OMEMO),
            api.omemo.devicelists.get(bare_jid, false, Strophe.NS.OMEMO2),
        ]);

        if (their_legacy.length === 0 && their_v2.length === 0) {
            throw new errors.CodedError(SEND_ERROR.NO_DEVICES, 'No OMEMO devices found to encrypt for');
        }

        only_ourselves = isOwnJID(contact_jid);
        // In a chat with ourselves, their devices are ours
        legacy_devices = [...((!only_ourselves && own_legacy_list?.devices.models) || []), ...their_legacy.models];
        v2_devices = [...((!only_ourselves && own_v2_list?.devices.models) || []), ...their_v2.models];
    }

    // Exclude our own sending device (we encrypt to our other devices, never the
    // one composing the message).
    const our_key = `${own_jid}/${_converse.state.omemo_store.get('device_id')}`;
    legacy_devices = legacy_devices.filter((d) => getDeviceKey(d) !== our_key);
    v2_devices = v2_devices.filter((d) => getDeviceKey(d) !== our_key);

    const legacy_only = !v2_devices.some((d) => d.get('active') && !isOwnJID(d.get('jid')));

    /** @param {import('./device.js').default} d */
    const isRecipient = (d) => only_ourselves || !isOwnJID(d.get('jid'));

    // A benign single-device failure (e.g. a stale/orphaned device with no
    // published bundle) must only drop that one device, not abort the whole send,
    // so fetchBundle swallows it. A genuinely actionable, contact-wide error
    // (presence-subscription-required, remote-server-not-found) is rethrown
    // instead: it aborts the send and propagates to the user, even when our own
    // other devices are still reachable (encrypting only to ourselves would
    // silently leave the intended recipient unable to read the message).
    /** @param {import('./device.js').default} d */
    const fetchBundle = async (d) => {
        try {
            await d.getBundle();
        } catch (e) {
            if (isActionableBundleError(e)) throw e;
            log.error(`Could not fetch the OMEMO bundle of device ${d.get('id')} of ${d.get('jid')}`);
            log.error(e);
        }
    };

    /**
     * Returns those devices that we have a session with, or could set one up with.
     * An existing session doesn't need the bundle.
     * @param {import('./device.js').default[]} devices
     * @param {import('./types').OMEMOVersion} version
     */
    const getReachableDevices = async (devices, version) => {
        await Promise.all(devices.map(fetchBundle));
        const sessions = await Promise.all(devices.map((d) => getSession(d, version)));
        return devices.filter((_d, i) => sessions[i] !== null);
    };

    // Deduplicate across versions: a device that supports both is addressed via
    // omemo:2 only (preferred), so we don't fetch its legacy bundle.
    const v2_keys = new Set(v2_devices.map(getDeviceKey));
    const [reachable_v2, reachable_legacy] = await Promise.all([
        getReachableDevices(v2_devices, Strophe.NS.OMEMO2),
        getReachableDevices(
            legacy_devices.filter((d) => !v2_keys.has(getDeviceKey(d))),
            Strophe.NS.OMEMO,
        ),
    ]);

    const reachable = [...reachable_v2, ...reachable_legacy];
    const fallback_devices = await getLegacyFallbackDevices(
        v2_devices.filter((d) => !reachable_v2.includes(d)),
        legacy_devices,
    );
    // We fetch these one by one, since an actionable error for one of them must not
    // abort a send that reaches another recipient device.
    let fallback_error;
    await Promise.all(
        fallback_devices.map(async (d) => {
            try {
                const devices = await getReachableDevices([d], Strophe.NS.OMEMO);
                reachable_legacy.push(...devices);
                reachable.push(...devices);
            } catch (e) {
                fallback_error = e;
            }
        }),
    );
    const error = reachable.some((d) => isRecipient(d) && canEncryptTo(d))
        ? undefined
        : (fallback_error ?? new errors.CodedError(SEND_ERROR.NO_DEVICES, 'No OMEMO devices found to encrypt for'));
    return { legacy: reachable_legacy, v2: reachable_v2, legacy_only, error };
}

/**
 * Returns the devices to encrypt to when sending something to the recipients of a chat.
 * Throws if none of them can read it, since it would otherwise look sent when only our
 * own other devices can.
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
async function getRecipientDevices(chatbox) {
    const { error, ...devices } = await getBundlesAndBuildSessions(chatbox);
    if (error) throw error;

    return devices;
}

/**
 * @param {string} plaintext
 * @returns {Promise<import('./types').EncryptedMessage>}
 */
async function encryptMessage(plaintext) {
    // The client MUST use fresh, randomly generated key/IV pairs
    // with AES-128 in Galois/Counter Mode (GCM).

    // For GCM a 12 byte IV is strongly suggested as other IV lengths
    // will require additional calculations. In principle any IV size
    // can be used as long as the IV doesn't ever repeat. NIST however
    // suggests that only an IV size of 12 bytes needs to be supported
    // by implementations.
    //
    // https://crypto.stackexchange.com/questions/26783/ciphertext-and-tag-size-and-iv-transmission-with-aes-in-gcm-mode
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.generateKey(KEY_ALGO, true, ['encrypt', 'decrypt']);
    const algo = /** @type {AesGcmParams} */ {
        iv,
        name: 'AES-GCM',
        tagLength: TAG_LENGTH,
    };
    const encrypted = await crypto.subtle.encrypt(algo, key, u.stringToArrayBuffer(plaintext));
    const length = encrypted.byteLength - ((128 + 7) >> 3);
    const ciphertext = encrypted.slice(0, length);
    const tag = encrypted.slice(length);
    const exported_key = await crypto.subtle.exportKey('raw', key);
    return {
        tag,
        key: exported_key,
        key_and_tag: u.appendArrayBuffer(exported_key, tag),
        payload: u.arrayBufferToBase64(ciphertext),
        iv: u.arrayBufferToBase64(iv),
    };
}

/**
 * @param {import('./types').EncryptedMessage} obj
 * @returns {Promise<string>}
 */
export async function decryptMessage(obj) {
    const key_obj = await crypto.subtle.importKey('raw', obj.key, KEY_ALGO, true, ['encrypt', 'decrypt']);
    const cipher = u.appendArrayBuffer(u.base64ToArrayBuffer(obj.payload), obj.tag);
    const algo = /** @type {AesGcmParams} */ {
        name: 'AES-GCM',
        iv: u.base64ToArrayBuffer(obj.iv),
        tagLength: TAG_LENGTH,
    };
    return u.arrayBufferToString(await crypto.subtle.decrypt(algo, key_obj, cipher));
}

/**
 * Groups an array of {payload, device} dicts by the device's bare JID.
 * Used to produce <keys jid="..."> groupings in the v2 <encrypted> element.
 * @param {Array<{payload: import('libomemo.js').EncryptResult, device: import('./device.js').default}>} dicts
 * @returns {Map<string, Array<{payload: import('libomemo.js').EncryptResult, device: import('./device.js').default}>>}
 */
function groupByJID(dicts) {
    const map = new Map();
    for (const entry of dicts) {
        const jid = entry.device.get('jid');
        if (!map.has(jid)) map.set(jid, []);
        map.get(jid).push(entry);
    }
    return map;
}

/**
 * @param {import('./device').default} device
 * @returns {boolean} Whether the device is active and not distrusted by the user.
 */
function canEncryptTo(device) {
    return device.get('trusted') != UNTRUSTED && device.get('active');
}

/**
 * Encrypt the given key material with the long-standing OMEMO session of each
 * eligible (trusted + active) recipient device.
 * @param {ArrayBuffer} key_and_tag
 * @param {import('./device').default[]} devices
 * @param {import('./types').OMEMOVersion} version
 */
function encryptKeyForDevices(key_and_tag, devices, version) {
    return Promise.all(devices.filter(canEncryptTo).map((d) => encryptKey(key_and_tag, d, version)));
}

/**
 * Build a legacy (eu.siacs.conversations.axolotl) `<encrypted>` element from
 * the per-device encrypted keys. When `payload` is null the result is a
 * KeyTransportElement (the `<payload>` is omitted), as used for heartbeats.
 * @param {Array<{payload: import('libomemo.js').EncryptResult, device: import('./device.js').default}>} legacy_dicts
 * @param {string} iv
 * @param {string|null} payload
 */
function buildLegacyEncryptedElement(legacy_dicts, iv, payload) {
    const sid = _converse.state.omemo_store.get('device_id');

    // An encrypted header is added to the message for each device that is
    // supposed to receive it. These headers simply contain the key that the
    // payload message is encrypted with, and they are separately encrypted
    // using the session corresponding to the counterpart device.
    return stx`<encrypted xmlns="${Strophe.NS.OMEMO}">
            <header sid="${sid}">
                ${legacy_dicts.map(({ payload: p, device }) => {
                    const prekey = 3 == p.type;
                    if (prekey) {
                        return stx`<key rid="${device.get('id')}" prekey="true">${btoa(p.body)}</key>`;
                    }
                    return stx`<key rid="${device.get('id')}">${btoa(p.body)}</key>`;
                })}
                <iv>${iv}</iv>
            </header>
            ${payload ? stx`<payload>${payload}</payload>` : ''}
        </encrypted>`;
}

/**
 * Build an OMEMO:2 (urn:xmpp:omemo:2) `<encrypted>` element from the per-device
 * encrypted keys. When `payload` is null the `<payload>` is omitted, yielding
 * an empty OMEMO message (used for heartbeats).
 * @param {Array<{payload: import('libomemo.js').EncryptResult, device: import('./device.js').default}>} v2_dicts
 * @param {string|null} payload
 */
function buildOMEMO2EncryptedElement(v2_dicts, payload) {
    // Group keys by recipient JID for the v2 <keys jid='...'> structure
    const by_jid = groupByJID(v2_dicts);
    const keys_elements = [];
    for (const [jid, entries] of by_jid) {
        const key_els = entries.map(({ payload: p, device }) => {
            if (p.kex) {
                return stx`<key rid="${device.get('id')}" kex="true">${btoa(p.body)}</key>`;
            }
            return stx`<key rid="${device.get('id')}">${btoa(p.body)}</key>`;
        });
        keys_elements.push(stx`<keys jid="${jid}">${key_els}</keys>`);
    }

    const sid = _converse.state.omemo_store.get('device_id');

    return stx`<encrypted xmlns="${Strophe.NS.OMEMO2}">
            <header sid="${sid}">${keys_elements}</header>
            ${payload ? stx`<payload>${payload}</payload>` : ''}
        </encrypted>`;
}

/**
 * @param {string} plaintext - the message body to encrypt (the legacy payload)
 * @param {import('./device').default[]} devices
 */
async function getLegacyEncryptedElement(plaintext, devices) {
    const { key_and_tag, iv, payload } = await encryptMessage(plaintext);

    // The 16 bytes key and the GCM authentication tag (The tag
    // SHOULD have at least 128 bit) are concatenated and for each
    // intended recipient device, i.e. both own devices as well as
    // devices associated with the contact, the result of this
    // concatenation is encrypted using the corresponding
    // long-standing OMEMO session.
    const legacy_dicts = await encryptKeyForDevices(key_and_tag, devices, Strophe.NS.OMEMO);
    return buildLegacyEncryptedElement(legacy_dicts, iv, payload);
}

/**
 * Build the metadata elements that go inside the OMEMO 2 SCE `<content>` envelope.
 *
 * These mirror the cleartext builders in `createMessageStanza`
 * ({@link module:headless-shared-model-with-messages}), but for encrypted
 * messages they live encrypted inside `<content>` instead of in cleartext.
 * Legacy OMEMO 1 recipients don't get them (its payload is a string, not an element)
 * and degrade gracefully.
 * @param {import('../../shared/message').default} message
 * @returns {import('strophe.js').Builder[]}
 */
function getSCEExtensions(message) {
    const { oob_url, is_spoiler, spoiler_hint, references, reply_to_id, reply_to } = message.attributes;
    // The `<active/>` chat state that `createMessageStanza` would otherwise add
    // in cleartext is carried here instead (it's gated out of the cleartext
    // stanza for encrypted messages), so it still clears the recipient's typing
    // indicator without leaking activity metadata to the server.
    const extensions = [stx`<active xmlns="${Strophe.NS.CHATSTATES}"/>`];
    if (oob_url) {
        extensions.push(stx`<x xmlns="${Strophe.NS.OUTOFBAND}"><url>${oob_url}</url></x>`);
    }
    if (is_spoiler) {
        extensions.push(stx`<spoiler xmlns="${Strophe.NS.SPOILER}">${spoiler_hint ?? ''}</spoiler>`);
    }
    references?.forEach((ref) => {
        extensions.push(stx`<reference xmlns="${Strophe.NS.REFERENCE}"
                begin="${ref.begin}"
                end="${ref.end}"
                type="${ref.type}"
                uri="${ref.uri}"></reference>`);
    });
    if (reply_to_id) {
        extensions.push(stx`<reply xmlns="${Strophe.NS.REPLY}" id="${reply_to_id}" to="${reply_to || ''}"></reply>`);
        const reply_fallback = message.get('fallback')?.[Strophe.NS.REPLY];
        if (reply_fallback) {
            extensions.push(
                stx`<fallback xmlns="${Strophe.NS.FALLBACK}" for="${Strophe.NS.REPLY}">
                    <body start="${reply_fallback.start}" end="${reply_fallback.end}"/>
                </fallback>`,
            );
        }
    }
    return extensions;
}

/**
 * @param {import('../../shared/chatbox').default} chat
 * @param {string|null} plaintext - the SCE `<body>` (omitted when falsy, e.g. a metadata-only message)
 * @param {import('strophe.js').Builder[]} extensions - extra elements for the SCE `<content>`
 * @param {import('./device').default[]} devices
 */
async function getOMEMO2EncryptedElement(chat, plaintext, extensions, devices) {
    const is_muc = chat instanceof MUC;
    const muc_jid = is_muc ? chat.get('jid') : null;
    const bare_jid = _converse.session.get('bare_jid');

    // Build SCE envelope and encrypt it. Body-coupled metadata
    // (references/reply/oob/spoiler/reactions) is encrypted inside <content>.
    const { key_and_tag, payload } = await encryptSCE(plaintext, { from_jid: bare_jid, to_jid: muc_jid }, extensions);

    const v2_dicts = await encryptKeyForDevices(key_and_tag, devices, Strophe.NS.OMEMO2);
    return buildOMEMO2EncryptedElement(v2_dicts, payload);
}

/**
 * Build a legacy heartbeat (KeyTransportElement): a fresh key/IV pair with no
 * `<payload>` (XEP-0384 0.3.0 §Sending a key). Encrypting an empty plaintext
 * with AES-GCM yields a valid 16-byte authentication tag and empty ciphertext,
 * so we reuse {@link encryptMessage} and simply drop the payload.
 * @param {import('./device').default[]} devices
 */
async function getLegacyHeartbeatElement(devices) {
    const { key_and_tag, iv } = await encryptMessage('');
    const legacy_dicts = await encryptKeyForDevices(key_and_tag, devices, Strophe.NS.OMEMO);
    return buildLegacyEncryptedElement(legacy_dicts, iv, null);
}

/**
 * Build an OMEMO:2 heartbeat (empty OMEMO message): per XEP-0384, 32 zero-bytes
 * are encrypted directly with the Double Ratchet session for each device and the
 * `<payload>` is omitted altogether.
 * @param {import('./device').default[]} devices
 */
async function getOMEMO2HeartbeatElement(devices) {
    const zero_bytes = new ArrayBuffer(32);
    const v2_dicts = await encryptKeyForDevices(zero_bytes, devices, Strophe.NS.OMEMO2);
    return buildOMEMO2EncryptedElement(v2_dicts, null);
}

/**
 * Send an OMEMO heartbeat (an empty/payload-less OMEMO message) to `chat` for
 * the given protocol version. Heartbeats forward the Double Ratchet so a peer's
 * message counter restarts at 0; see the XEP-0384 "counter of 53 or higher"
 * rule. The message carries no `<body>`, so it produces no visible/stored chat
 * message. We reuse the normal send-path session setup so every (trusted,
 * active) device gets the heartbeat and any missing sessions are (re)built.
 * @param {import('../../shared/chatbox.js').default} chat
 * @param {import('./types').OMEMOVersion} version
 */
export async function sendOMEMOHeartbeat(chat, version) {
    const is_v2 = version === Strophe.NS.OMEMO2;
    // A heartbeat can also be owed to one of our own devices, so it doesn't matter
    // whether any of the recipients can be reached.
    const { legacy, v2, error } = await getBundlesAndBuildSessions(chat);
    const devices = is_v2 ? v2 : legacy;
    if (error && !devices.some(canEncryptTo)) throw error;
    if (!devices.length) return;

    const encrypted_el = is_v2 ? await getOMEMO2HeartbeatElement(devices) : await getLegacyHeartbeatElement(devices);

    const is_muc = chat instanceof MUC;

    const stanza = stx`<message xmlns="jabber:client"
            from="${_converse.session.get('jid')}"
            to="${chat.get('jid')}"
            type="${is_muc ? 'groupchat' : 'chat'}"
            id="${u.getUniqueId()}">
        ${encrypted_el}
        <encryption xmlns="${Strophe.NS.EME}" namespace="${is_v2 ? Strophe.NS.OMEMO2 : Strophe.NS.OMEMO}"/>
        <store xmlns="${Strophe.NS.HINTS}"/>
    </message>`;
    api.send(stanza);
}

/**
 * Send a XEP-0085 chat state notification for an OMEMO-active chat.
 *
 * Called from the `change:chat_state` listener added by {@link onChatInitialized}.
 * The cleartext path in `sendChatState` / `MUC#sendChatState` is suppressed
 * when `omemo_active`, so this function is solely responsible for the outgoing
 * notification in encrypted sessions.
 *
 * - OMEMO:2 devices present → encrypted SCE stanza with `<no-store>` hints.
 * - Legacy-only session (no v2 devices) → cleartext stanza, matching what
 *   other clients do for legacy OMEMO.
 * - Mixed session (both v2 and legacy devices) → encrypted only; legacy
 *   devices in a mixed session do not receive a CSN.
 * - OMEMO:2 devices listed, but none reachable → nothing, so that we don't fall
 *   back to cleartext.
 *
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
async function sendOMEMO2ChatState(chatbox) {
    if (!chatbox.get('omemo_active')) return;

    const chat_state = chatbox.get('chat_state');
    if (!chat_state) return;

    const allowed = api.settings.get('send_chat_state_notifications');
    if (!allowed || (Array.isArray(allowed) && !allowed.includes(chat_state))) {
        return;
    }

    const is_muc = chatbox instanceof MUC;
    if (is_muc) {
        // Mirror the guards in MUC#sendChatState
        if (!(/** @type {MUC} */ (chatbox).isEntered())) return;
        if (
            /** @type {MUC} */ (chatbox).features?.get('moderated') &&
            /** @type {MUC} */ (chatbox).getOwnRole() === 'visitor'
        )
            return;
        if (chat_state === 'gone') return; // <gone/> not applicable in MUC
    }

    const jid = chatbox.get('jid');
    const type = is_muc ? 'groupchat' : 'chat';
    const { v2, legacy_only } = await getRecipientDevices(chatbox);

    if (v2.length) {
        const el = await getOMEMO2EncryptedElement(
            chatbox,
            null,
            [stx`<${Stanza.unsafeXML(chat_state)} xmlns="${Strophe.NS.CHATSTATES}"/>`],
            v2,
        );
        api.send(
            stx`<message xmlns="jabber:client"
                    from="${_converse.session.get('jid')}"
                    to="${jid}"
                    type="${type}"
                    id="${u.getUniqueId()}">
                ${el}
                <encryption xmlns="${Strophe.NS.EME}" namespace="${Strophe.NS.OMEMO2}"/>
                <no-store xmlns="${Strophe.NS.HINTS}"/>
                <no-permanent-store xmlns="${Strophe.NS.HINTS}"/>
            </message>`,
        );
    } else if (legacy_only) {
        // Legacy-only session: send cleartext, same as non-OMEMO clients do.
        api.send(
            stx`<message to="${jid}" type="${type}" xmlns="jabber:client">
                <${Stanza.unsafeXML(chat_state)} xmlns="${Strophe.NS.CHATSTATES}"/>
                <no-store xmlns="${Strophe.NS.HINTS}"/>
                <no-permanent-store xmlns="${Strophe.NS.HINTS}"/>
            </message>`,
        );
    }
}

/**
 * Send a XEP-0333 chat marker for an OMEMO-active chat.
 *
 * Called from {@link sendMarker} in `shared/actions.js` when `omemo_active` is
 * set. The cleartext path is suppressed in that case, so this function is solely
 * responsible for the outgoing marker in encrypted sessions.
 *
 * - OMEMO:2 devices present → encrypted SCE stanza.
 * - Legacy-only session (no v2 devices) → cleartext marker, matching what
 *   other clients do for legacy OMEMO.
 * - Mixed session (both v2 and legacy devices) → encrypted only; legacy
 *   devices in a mixed session do not receive the marker.
 * - OMEMO:2 devices listed, but none reachable → nothing, so that we don't fall
 *   back to cleartext.
 *
 * @param {import('../../shared/chatbox.js').default} chatbox
 * @param {string} to_jid
 * @param {string} msg_id - the `id` of the message being marked
 * @param {string} type - marker type ('displayed', 'received', 'acknowledged')
 * @param {string} [msg_type] - 'chat' or 'groupchat'; defaults to 'chat'
 */
export async function sendOMEMO2Marker(chatbox, to_jid, msg_id, type, msg_type) {
    const stanza_type = msg_type || 'chat';
    const { v2, legacy_only } = await getRecipientDevices(chatbox);

    if (v2.length) {
        const el = await getOMEMO2EncryptedElement(
            chatbox,
            null,
            [stx`<${Stanza.unsafeXML(type)} xmlns="${Strophe.NS.MARKERS}" id="${msg_id}"/>`],
            v2,
        );
        api.send(
            stx`<message xmlns="jabber:client"
                    from="${_converse.session.get('jid')}"
                    to="${to_jid}"
                    type="${stanza_type}"
                    id="${u.getUniqueId()}">
                ${el}
                <encryption xmlns="${Strophe.NS.EME}" namespace="${Strophe.NS.OMEMO2}"/>
            </message>`,
        );
    } else if (legacy_only) {
        // Legacy-only session: send cleartext marker, same as non-OMEMO clients do.
        api.send(
            stx`<message from="${_converse.session.get('jid')}"
                    id="${u.getUniqueId()}"
                    to="${to_jid}"
                    type="${stanza_type}"
                    xmlns="jabber:client">
                <${Stanza.unsafeXML(type)} xmlns="${Strophe.NS.MARKERS}" id="${msg_id}"/>
            </message>`,
        );
    }
}

/**
 * Encrypt `plaintext` (and, for omemo:2, `extensions` inside the SCE
 * `<content>`) for every reachable recipient device of `chat`, returning the
 * OMEMO `<encrypted>` element(s) to attach to a message stanza plus the EME
 * (XEP-0380) namespace to advertise.
 *
 * Without `plaintext`, legacy devices are skipped, so `elements` is empty when no
 * recipient has an omemo:2 device. Throws if some do, but we can't reach any.
 *
 * @param {import('../../shared/chatbox').default} chat
 * @param {string|null} plaintext - the body (legacy payload / omemo:2 SCE `<body>`)
 * @param {import('strophe.js').Builder[]} [extensions] - encrypted SCE `<content>` children
 * @returns {Promise<{elements: import('strophe.js').Builder[], eme_ns: string}>}
 */
export async function getEncryptedElements(chat, plaintext, extensions = []) {
    await waitUntilSetUp();
    const { legacy, v2, legacy_only } = await getRecipientDevices(chat);

    if (!plaintext && !legacy_only) {
        // Reaching only our own omemo:2 devices isn't enough, the recipients would miss it.
        const own_jid = _converse.session.get('bare_jid').toLowerCase();
        if (v2.every((d) => Strophe.getBareJidFromJid(d.get('jid')).toLowerCase() === own_jid)) {
            throw new errors.CodedError(SEND_ERROR.NO_DEVICES, 'No OMEMO 2 devices found to encrypt for');
        }
    }

    const elements = [];
    // Legacy OMEMO can only carry text, so without any there's nothing to send.
    if (legacy.length > 0 && plaintext) {
        elements.push(await getLegacyEncryptedElement(plaintext, legacy));
    }
    if (v2.length > 0) {
        elements.push(await getOMEMO2EncryptedElement(chat, plaintext, extensions, v2));
    }
    // Advertise the newest method present (v2 if any device uses it). If no recipient
    // can be encrypted to, getRecipientDevices has already thrown.
    const eme_ns = v2.length > 0 ? Strophe.NS.OMEMO2 : Strophe.NS.OMEMO;
    return { elements, eme_ns };
}

/**
 * Handler for the `createMessageStanza` hook: for an encrypted outgoing chat
 * message, attach the OMEMO `<encrypted>` element(s) (plus store + EME hints) to
 * the stanza that was built from the Message model. Non-encrypted messages pass
 * through untouched. A send failure is classified by {@link handleMessageSendError},
 * which re-throws the coded error to abort the send.
 *
 * @param {import('../../shared/chatbox').default} chat
 * @param {import('../../shared/types').MessageAndStanza} data
 * @return {Promise<import('../../shared/types').MessageAndStanza>}
 */
export async function createMessageStanzaHandler(chat, data) {
    const { stanza, message } = data;

    if (!message.get('is_encrypted')) return data;

    try {
        if (!message.get('body')) throw new Error('No message body to encrypt!');

        // After a drop, it's kept as a pending message.
        const encrypted = await unlessDropped(
            _converse,
            getEncryptedElements(chat, message.get('plaintext'), getSCEExtensions(message)),
        );
        if (!encrypted) throw new errors.CodedError('not-connected', 'Message not sent, the connection dropped');

        const { elements, eme_ns } = encrypted;
        for (const el of elements) {
            stanza.cnode(el).root();
        }
        stanza.cnode(stx`<store xmlns="${Strophe.NS.HINTS}"/>`).root();
        stanza.cnode(stx`<encryption xmlns="${Strophe.NS.EME}" namespace="${eme_ns}"/>`).root();
        return { message, stanza };
    } catch (e) {
        handleMessageSendError(/** @type {Error} */ (e)); // attaches the error code and re-throws
    }
}

/**
 * @param {import('../../shared/chatbox.js').default} chat
 * @param {import('../../shared/types').MessageAttributes} attrs
 * @return {Promise<import('../../shared/types').MessageAttributes>}
 */
export async function getOutgoingMessageAttributes(chat, attrs) {
    const { __ } = _converse;
    if (attrs.body && (await shouldEncrypt(chat))) {
        return {
            ...attrs,
            is_encrypted: true,
            plaintext: attrs.body,
            body: __(
                'This is an OMEMO encrypted message which your client doesn’t seem to support. ' +
                    'Find more information on https://conversations.im/omemo',
            ),
        };
    }
    return attrs;
}

/**
 * Checks whether the contact advertises any OMEMO-compatible devices.
 * Legacy is checked first and short-circuits.
 * @param {string} jid
 * @returns {Promise<boolean|undefined>} Undefined if they have no devices that we know of,
 *      but a device list couldn't be fetched, so that we can't tell.
 */
export async function contactHasOMEMOSupport(jid) {
    let is_known = true;
    for (const version of [Strophe.NS.OMEMO, Strophe.NS.OMEMO2]) {
        const devices = await u.omemo.getDevicesForContact(jid, version);
        if (devices.length > 0) return true;

        const devicelist = await api.omemo.devicelists.get(jid, false, version);
        if (!devicelist || devicelist.lastFetchFailed) is_known = false;
    }
    return is_known ? false : undefined;
}

/**
 * The first support check of each chat, which starts by restoring its encryption state.
 * @type {WeakMap<import('../../shared/chatbox.js').default, {restored: Promise<void>, checked: Promise<void>}>}
 */
const first_checks = new WeakMap();

/**
 * The chats for which we've found out whether they support OMEMO. Until then,
 * a chat that should be encrypted isn't to be treated as one that can't be.
 * @type {WeakSet<import('../../shared/chatbox.js').default>}
 */
const settled_chats = new WeakSet();

/**
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
function getFirstCheck(chatbox) {
    let first_check = first_checks.get(chatbox);
    if (!first_check) {
        const restored = restoreOMEMOActive(chatbox);
        first_check = { restored, checked: restored.then(() => checkOMEMOSupported(chatbox)) };
        first_checks.set(chatbox, first_check);
    }
    return first_check;
}

/**
 * Applies the user's last explicit choice for this chat. That's done before we know whether
 * OMEMO is supported, since what's sent in the meantime would otherwise go out unencrypted.
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
async function restoreOMEMOActive(chatbox) {
    if (!_converse.state.config.get('trusted')) return;

    const active = (await fetchOMEMOActiveStates()).get(chatbox.get('jid'));
    if (active) {
        // Also marked as supported, so that the user can still switch it off
        chatbox.set({ 'omemo_supported': true, 'omemo_active': true });
    } else if (active === false) {
        chatbox.set('omemo_active', false);
    }
}

/**
 * Whether we know that this is a groupchat which can't be encrypted.
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
function isIneligibleMUC(chatbox) {
    if (chatbox.get('type') !== constants.CHATROOMS_TYPE) return false;

    const chatroom = /** @type {MUC} */ (chatbox);
    return !!chatroom.features.get('fetched') && !isOMEMOMUCEligible(chatroom);
}

/**
 * Whether what's sent to this chat now must be encrypted.
 * @param {import('../../shared/chatbox.js').default} chatbox
 * @returns {Promise<boolean>}
 */
export async function shouldEncrypt(chatbox) {
    const type = chatbox.get('type');
    if (type === constants.CHATROOMS_TYPE || type === constants.PRIVATE_CHAT_TYPE) {
        const { restored, checked } = getFirstCheck(chatbox);
        await restored;

        // `omemo_active` doesn't say so, since it may be left over from an earlier session.
        const isUndecided = () =>
            api.settings.get('omemo_default') &&
            getOMEMOActiveState(chatbox.get('jid')) === undefined &&
            !settled_chats.has(chatbox) &&
            !isIneligibleMUC(chatbox);

        // With only `omemo_default` to go by, a contact who doesn't support OMEMO is to get
        // the message unencrypted, so we first have to find out.
        if (type === constants.PRIVATE_CHAT_TYPE && isUndecided() && api.connection.authenticated()) {
            const failed = setup_failed.then(() => true);
            const has_failed = await Promise.race([unlessDropped(_converse, checked), failed]);
            // Refused rather than sent unencrypted. The user can then switch encryption off.
            if (has_failed && isUndecided()) chatbox.set({ 'omemo_supported': true, 'omemo_active': true });
        }
        if (isUndecided()) return true;
    }
    return !!chatbox.get('omemo_active');
}

/**
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
async function checkOMEMOSupported(chatbox) {
    // OMEMO is never initialized on an untrusted device (see `initOMEMO`), so
    // `OMEMOInitialized` never resolves and we'd wait forever below. Mark it
    // unsupported up front so the UI doesn't offer encryption. See #2336.
    if (!_converse.state.config.get('trusted')) {
        settled_chats.add(chatbox);
        chatbox.set('omemo_supported', false);
        return;
    }

    /** @type {boolean|undefined} */
    let supported = false;
    if (chatbox.get('type') === constants.CHATROOMS_TYPE) {
        if (!isIneligibleMUC(chatbox)) await api.waitUntil('OMEMOInitialized');
        const chatroom = /** @type {MUC} */ (chatbox);
        supported = isOMEMOMUCEligible(chatroom);
        // We'll check again once we know the groupchat's features.
        if (!supported && !chatroom.features.get('fetched')) return;
    } else if (chatbox.get('type') === constants.PRIVATE_CHAT_TYPE) {
        supported = await contactHasOMEMOSupport(chatbox.get('jid'));
    }

    if (settled_chats.has(chatbox)) {
        chatbox.set('omemo_supported', supported);
        return;
    }

    // The user's last explicit choice for this chat, falling back to
    // `omemo_default` when no choice has been remembered yet
    const active = getOMEMOActiveState(chatbox.get('jid')) ?? (api.settings.get('omemo_default') || undefined);
    if (supported === undefined) {
        // We can't tell. If the chat should be encrypted, a message that can't be
        // is better refused than sent unencrypted.
        if (!active) return;
        supported = true;
    }
    // The groupchat's configuration may change, and its remembered choice then still applies.
    if (!isIneligibleMUC(chatbox)) settled_chats.add(chatbox);
    if (!supported) {
        chatbox.set({ 'omemo_supported': false, 'omemo_active': false });
    } else {
        chatbox.set({ 'omemo_supported': true, ...(active !== undefined && { 'omemo_active': active }) });
    }
}

/**
 * @param {MUC} chatroom
 * @param {import('../../plugins/muc/occupant').default} occupant
 */
async function onOccupantAdded(chatroom, occupant) {
    if (occupant.isSelf() || !isOMEMOMUCEligible(chatroom)) {
        return;
    }
    const { __ } = _converse;
    if (chatroom.get('omemo_active')) {
        const supported = await contactHasOMEMOSupport(occupant.get('jid'));
        // Not when we can't tell, since that would send what follows unencrypted.
        if (supported === false) {
            chatroom.createMessage({
                'message': __(
                    "%1$s doesn't appear to have a client that supports OMEMO. " +
                        'Encrypted chat will no longer be possible in this grouchat.',
                    occupant.get('nick'),
                ),
                'type': 'error',
            });
            chatroom.save({ 'omemo_active': false, 'omemo_supported': false });
        }
    }
}

/**
 * @param {import('../../shared/chatbox.js').default} chatbox
 */
export function onChatInitialized(chatbox) {
    getFirstCheck(chatbox);

    chatbox.on('change:chat_state', () => {
        // Nothing to bother the user with, it fails for the message itself as well
        sendOMEMO2ChatState(chatbox).catch((e) => log.warn(`Could not send an encrypted chat state: ${e}`));
    });

    if (chatbox.get('type') === constants.CHATROOMS_TYPE) {
        /** @type {MUC} */ (chatbox).occupants.on(
            'add',
            /** @param {import('../../plugins/muc/occupant').default} o */ (o) =>
                onOccupantAdded(/** @type {MUC} */ (chatbox), o),
        );
        /** @type {MUC} */ (chatbox).features.on('change', () =>
            getFirstCheck(chatbox).restored.then(() => checkOMEMOSupported(chatbox)),
        );
    }
}

/**
 * @param {import('../../shared/message').default} message
 * @param {import('../../shared/types').FileUploadMessageAttributes} attrs
 */
export function setEncryptedFileURL(message, attrs) {
    if (message.file.xep454_ivkey) {
        const url = attrs.oob_url.replace(/^https?:/, 'aesgcm:') + '#' + message.file.xep454_ivkey;
        return {
            ...attrs,
            ...{
                oob_url: null, // Since only the body gets encrypted, we don't set the oob_url
                message: url,
                body: url,
            },
        };
    }
    return attrs;
}

/**
 * @param {File} file
 * @returns {Promise<File>}
 */
export async function encryptFile(file) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, await file.arrayBuffer());
    const exported_key = await crypto.subtle.exportKey('raw', key);
    const encrypted_file = new File([encrypted], file.name, { type: file.type, lastModified: file.lastModified });

    Object.assign(encrypted_file, { xep454_ivkey: arrayBufferToHex(iv) + arrayBufferToHex(exported_key) });
    return encrypted_file;
}

Object.assign(u, {
    omemo: {
        ...u.omemo,
        decryptMessage,
        decryptSCE,
        encryptMessage,
        encryptSCE,
        generateFingerprint,
        getDevicesForContact,
        getOMEMOActiveState,
        getVersionedStore,
        setOMEMOActiveState,
    },
});
