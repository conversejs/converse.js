/**
 * Runs under Node, with the real libomemo.js. The browser suites mock the
 * library, so they can't tell whether a contact can use the keys we publish.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _converse, api, converse } from '../../../index-node.js';
import { getCrypto } from '../crypto.js';
import { parseBundle, parseBundleV2 } from '../parsers.js';
import OMEMOStore from '../store.js';
import { VersionedOMEMOStore } from '../versioned-store.js';

const { Strophe, sizzle, u } = converse.env;
const { OMEMO, OMEMO2 } = Strophe.NS;

const DEVICE_ID = 1234;
let contact_device_id = 0;

/** @returns {Promise<OMEMOStore>} The store of a device that has an identity, but no prekeys yet */
async function createStore() {
    const { KeyHelper } = await getCrypto();
    const { privKey, pubKey } = await KeyHelper.generateIdentityKeyPair();
    const store = new OMEMOStore({
        device_id: DEVICE_ID,
        identity_keypair: { privKey: u.arrayBufferToBase64(privKey), pubKey: u.arrayBufferToBase64(pubKey) },
    });
    vi.spyOn(store, 'sync').mockImplementation(() => {});
    return store;
}

/** Publishes the store's bundles, and returns them the way a contact reads them. */
async function publish(store) {
    const pubsub = { publish: vi.fn(async () => {}) };
    Object.assign(api, { pubsub });
    await store.publishBundle();
    await vi.waitFor(() => expect(pubsub.publish).toHaveBeenCalledTimes(2));

    const bundles = pubsub.publish.mock.calls.map(([, , item]) => sizzle('bundle', item.tree()).pop());
    return {
        [OMEMO]: parseBundle(bundles.find((el) => el.getAttribute('xmlns') === OMEMO)),
        [OMEMO2]: parseBundleV2(bundles.find((el) => el.getAttribute('xmlns') === OMEMO2)),
    };
}

/** Has a new contact device start a session with one of our prekeys, and returns what we decrypt. */
async function receiveFirstMessage(store, version, bundle, prekey) {
    const { OMEMOAddress, SessionBuilder, SessionCipher } = await getCrypto();
    const contact_store = new VersionedOMEMOStore(await createStore(), version);
    const our_address = new OMEMOAddress('romeo@montague.lit', DEVICE_ID);
    await new SessionBuilder(contact_store, our_address, version).processPreKey({
        registrationId: DEVICE_ID,
        identityKey: u.base64ToArrayBuffer(bundle.identity_key),
        signedPreKey: {
            keyId: bundle.signed_prekey.id,
            publicKey: u.base64ToArrayBuffer(bundle.signed_prekey.public_key),
            signature: u.base64ToArrayBuffer(bundle.signed_prekey.signature),
        },
        preKey: { keyId: prekey.id, publicKey: u.base64ToArrayBuffer(prekey.key) },
    });
    const { body } = await new SessionCipher(contact_store, our_address, version).encrypt(
        new TextEncoder().encode('Wherefore art thou').buffer,
    );

    const contact_address = new OMEMOAddress('juliet@capulet.lit', ++contact_device_id);
    const our_cipher = new SessionCipher(new VersionedOMEMOStore(store, version), contact_address, version);
    const { plaintext } = await our_cipher.decryptPreKeyWhisperMessage(body, 'binary');
    return new TextDecoder().decode(plaintext);
}

const ids = (bundle) => bundle.prekeys.map(({ id }) => id);

describe('The OMEMO store, with real keys', () => {
    beforeEach(() => {
        _converse.NUM_PREKEYS = 3;
    });
    afterEach(() => {
        _converse.NUM_PREKEYS = 100;
    });

    it.each([OMEMO, OMEMO2])('publishes no prekey that a contact cannot start a session with (%s)', async (version) => {
        const store = await createStore();
        await store.ensureProvisioned();
        const bundle = (await publish(store))[version];
        expect(bundle.prekeys).toHaveLength(3);

        for (const prekey of bundle.prekeys) {
            expect(await receiveFirstMessage(store, version, bundle, prekey)).toBe('Wherefore art thou');
        }
    });

    it('numbers its keys from 1, since XEP-0384 excludes 0', async () => {
        const store = await createStore();
        await store.ensureProvisioned();
        const bundles = await publish(store);

        expect(bundles[OMEMO2].signed_prekey.id).toBe(1);
        expect(ids(bundles[OMEMO2])).toEqual([1, 2, 3]);
        expect(ids(bundles[OMEMO])).toEqual([1, 2, 3]);
    });

    it('replaces the ids 0 of a device that was provisioned with them, and keeps its other keys', async () => {
        const { KeyHelper } = await getCrypto();
        const store = await createStore();
        const identity = store.getIdentityKeyPair();
        store.storeSignedPreKey(await KeyHelper.generateSignedPreKey(identity, 0, OMEMO));
        store.storeSignedPreKeyV2(await KeyHelper.generateSignedPreKey(identity, 0, OMEMO2));
        for (const id of [0, 1, 2]) {
            store.storePreKey(id, (await KeyHelper.generatePreKey(id)).keyPair);
        }
        const before = await publish(store);

        expect(await store.ensureProvisioned()).toBe(true);
        expect(store.get('bundle_published')).toBe(false);
        const after = await publish(store);
        expect(await store.ensureProvisioned()).toBe(false);

        for (const version of [OMEMO, OMEMO2]) {
            expect(ids(after[version])).toEqual([1, 2, 3]);
            expect(after[version].prekeys.slice(0, 2)).toEqual(before[version].prekeys.slice(1));
        }
        expect(after[OMEMO2].signed_prekey).toEqual({ ...before[OMEMO2].signed_prekey, id: 1 });
        expect(after[OMEMO].signed_prekey).toEqual(before[OMEMO].signed_prekey);

        // A contact that still has the bundle from before can go on using it.
        const { [OMEMO]: legacy, [OMEMO2]: v2 } = before;
        expect(await receiveFirstMessage(store, OMEMO, legacy, legacy.prekeys[1])).toBe('Wherefore art thou');
        expect(await receiveFirstMessage(store, OMEMO2, v2, v2.prekeys[2])).toBe('Wherefore art thou');
    });
});
