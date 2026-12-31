import { KeyHelper, curvePubKeyToEd25519PubKey } from 'libomemo.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { _converse, api, constants, converse } from '@converse/headless';
import { ERRORS } from '../protocol.js';
import { JID, startDaemon } from './harness.js';
import { start } from '../daemon.js';

const { Strophe, stx, u } = converse.env;
const { OMEMO, OMEMO2 } = Strophe.NS;

const JULIET = 'juliet@capulet.lit';
const BENVOLIO = 'benvolio@montague.lit';
const MERCUTIO = 'mercutio@montague.lit';
const NURSE = 'nurse@capulet.lit';

/** The ids in the OMEMO 2 device list on someone's server. It refuses requests for the list if that's null. */
const V2_DEVICES = { [NURSE]: null };
const ROSTER = [
    { jid: JULIET, name: 'Juliet Capulet' },
    { jid: BENVOLIO, name: 'Benvolio' },
    { jid: MERCUTIO, name: 'Mercutio' },
    { jid: NURSE, name: 'Nurse' },
];

/** A legacy identity key: a 0x05 type byte, then 32 bytes of key. Its fingerprint is the 32 bytes. */
const IDENTITY_KEY = Buffer.from([5, ...Array(32).fill(7)]).toString('base64');
const FINGERPRINT = '07'.repeat(32);

/** An OMEMO 2 identity key has no type byte. */
const IDENTITY_KEY_V2 = Buffer.from(Array(32).fill(9)).toString('base64');
const FINGERPRINT_V2 = '09'.repeat(32);

/** A bundle for each OMEMO version, of which only the identity keys are real enough to use. */
const BUNDLES = Object.fromEntries(
    [
        [OMEMO, IDENTITY_KEY],
        [OMEMO2, IDENTITY_KEY_V2],
    ].map(([version, identity_key]) => [
        version,
        {
            identity_key,
            signed_prekey: { id: 1, public_key: '8888', signature: '7777' },
            prekeys: [{ id: 1, key: '6666' }],
        },
    ]),
);

/** The bundles of a new device, with keys that messages can be encrypted with. */
async function generateBundles() {
    const identity = await KeyHelper.generateIdentityKeyPair();
    const prekey = await KeyHelper.generatePreKey(1);
    const bundleFor = async (version) => {
        // OMEMO 2 publishes keys without the type byte, and the identity key in its Ed25519 form.
        const encode = (key) => u.arrayBufferToBase64(version === OMEMO2 ? key.slice(1) : key);
        const signed = await KeyHelper.generateSignedPreKey(identity, 1, version);
        return {
            identity_key:
                version === OMEMO2
                    ? u.arrayBufferToBase64(await curvePubKeyToEd25519PubKey(identity.pubKey))
                    : encode(identity.pubKey),
            signed_prekey: {
                id: 1,
                public_key: encode(signed.keyPair.pubKey),
                signature: u.arrayBufferToBase64(signed.signature),
            },
            prekeys: [{ id: 1, key: encode(prekey.keyPair.pubKey) }],
        };
    };
    return { [OMEMO]: await bundleFor(OMEMO), [OMEMO2]: await bundleFor(OMEMO2) };
}

/**
 * Answers the PubSub requests the daemon sends on the connection it has now,
 * with empty results: a server holding no PEP data for anyone yet. Without
 * the answers OMEMO never finishes setting up. The OMEMO 2
 * device lists come from {@link V2_DEVICES}. Returns a function that stops it.
 * @param {import('@converse/headless').ConversePrivateGlobal['api']} api
 */
function answerPubSub(api) {
    const connection = api.connection.get();
    const answered = new Set();
    const timer = setInterval(() => {
        for (const iq of connection.IQ_stanzas) {
            const id = iq.getAttribute('id');
            if (answered.has(id) || !iq.querySelector('pubsub')) continue;
            answered.add(id);
            const wrapper = new Strophe.Builder('wrapper').tree();
            const jid = iq.getAttribute('to');
            const is_v2_list = iq.querySelector('items')?.getAttribute('node') === Strophe.NS.OMEMO2_DEVICELIST;
            const ids = is_v2_list ? V2_DEVICES[jid] : undefined;
            let answer = stx`<iq xmlns="jabber:client" type="result" id="${id}"/>`;
            if (ids === null) {
                answer = stx`<iq xmlns="jabber:client" type="error" id="${id}" from="${jid}">
                        <error type="cancel"><service-unavailable xmlns="${Strophe.NS.STANZAS}"/></error>
                    </iq>`;
            } else if (ids) {
                answer = stx`<iq xmlns="jabber:client" type="result" id="${id}" from="${jid}">
                        <pubsub xmlns="${Strophe.NS.PUBSUB}">
                            <items node="${Strophe.NS.OMEMO2_DEVICELIST}"><item id="current">
                                <devices xmlns="${OMEMO2}">${ids.map((id) => stx`<device id="${id}"/>`)}</devices>
                            </item></items>
                        </pubsub>
                    </iq>`;
            }
            wrapper.appendChild(answer.tree());
            connection._dataRecv(wrapper);
        }
    }, 10);
    return () => clearInterval(timer);
}

describe('OMEMO', () => {
    let daemon, stopAnswering, restricted, full;

    beforeAll(async () => {
        daemon = await startDaemon({ roster: ROSTER, settings: { omemo_default: false } });
        stopAnswering = answerPubSub(daemon.api);
        await api.waitUntil('OMEMOInitialized');
        full = await daemon.connect();
        restricted = await daemon.connect({ access: 'restricted' });
    });

    afterAll(async () => {
        stopAnswering?.();
        restricted?.close();
        full?.close();
        await daemon?.daemon?.stop();
    });

    /**
     * Gives a contact a device with a bundle for each of the given OMEMO
     * versions, as the server would have listed it.
     * @param {string} jid
     * @param {string} id
     * @param {string[]} versions
     * @param {Record<string, object>} [bundles] - By version
     */
    async function addDevice(jid, id, versions, bundles = BUNDLES) {
        for (const version of versions) {
            const list = await api.omemo.devicelists.get(jid, true, version);
            const device = await list.devices.create({ id, jid }, { promise: true });
            device.save({ bundle: bundles[version] });
        }
    }

    /** Lists a contact's OMEMO 2 devices anew, as the server does when they change. */
    function pushV2Devices(jid, ids) {
        daemon.receive(stx`
            <message xmlns="jabber:client" from="${jid}" to="${JID}" type="headline">
                <event xmlns="${Strophe.NS.PUBSUB}#event">
                    <items node="${Strophe.NS.OMEMO2_DEVICELIST}">
                        <item id="current">
                            <devices xmlns="${OMEMO2}">${ids.map((id) => stx`<device id="${id}"/>`)}</devices>
                        </item>
                    </items>
                </event>
            </message>`);
    }

    /** Sends an encrypted message, and returns the OMEMO versions it has a key in, for each device. */
    async function sendEncrypted(jid) {
        const chat = await api.chats.get(jid, {}, true);
        await chat.initialized;
        chat.save('omemo_active', true);
        const { sent_stanzas } = api.connection.get();
        const count = sent_stanzas.length;
        await full.request('messages.send', { to: jid, body: 'A plague on both your houses' });

        const keys = {};
        for (const el of sent_stanzas.slice(count).flatMap((s) => [...s.querySelectorAll('encrypted')])) {
            for (const key of el.querySelectorAll('key')) {
                (keys[key.getAttribute('rid')] ??= []).push(el.getAttribute('xmlns'));
            }
        }
        return keys;
    }

    /**
     * Delivers an OMEMO message whose key is for some other device, so that this one can't read it.
     * @param {string} from
     */
    function receiveEncryptedForSomeoneElse(from) {
        daemon.receive(stx`
            <message xmlns="jabber:client" from="${from}/balcony" to="${JID}" type="chat" id="${u.getUniqueId()}">
                <encrypted xmlns="${Strophe.NS.OMEMO}">
                    <header sid="555">
                        <key rid="999" prekey="false">AAAA</key>
                        <iv>AAAA</iv>
                    </header>
                    <payload>AAAA</payload>
                </encrypted>
                <body>I couldn't read this on my side</body>
                <encryption xmlns="${Strophe.NS.EME}" namespace="${Strophe.NS.OMEMO}"/>
            </message>`);
    }

    describe('devices', () => {
        it("lists the daemon's own device, and marks it as this one", async () => {
            const { devices, encrypted } = await full.request('omemo.devices.list', { conversation: JID });
            const device_id = String(_converse.state.omemo_store.get('device_id'));

            expect(encrypted).toBe(false);
            expect(devices).toContainEqual(
                expect.objectContaining({ id: device_id, this_device: true, active: true, trust: 'undecided' }),
            );
        });

        it("lists a contact's devices, with their trust and fingerprint", async () => {
            await addDevice(JULIET, '555', [OMEMO, OMEMO2]);
            await addDevice(JULIET, '777', [OMEMO2]);
            const { devices } = await full.request('omemo.devices.list', { conversation: JULIET });

            const legacy = { version: 'legacy', active: true, trust: 'undecided', fingerprint: FINGERPRINT };
            const omemo2 = { version: 'omemo2', active: true, trust: 'undecided', fingerprint: FINGERPRINT_V2 };
            const device = { this_device: false, active: true, trust: 'undecided' };
            expect(devices).toEqual([
                { ...device, id: '555', versions: [legacy, omemo2] },
                { ...device, id: '777', versions: [omemo2] },
            ]);
        });

        it("lists a contact's legacy devices if their OMEMO 2 devices can't be fetched", async () => {
            await addDevice(NURSE, '555', [OMEMO]);
            const { devices } = await full.request('omemo.devices.list', { conversation: NURSE });
            expect(devices.map((d) => d.id)).toEqual(['555']);
        });

        it('changes trust before the server answers, and keeps the latest change', async () => {
            const { devicelists, devicelists_v2 } = _converse.state;
            const device = devicelists.get(NURSE).devices.get('555');
            const setTrust = (trust) =>
                full.request('omemo.devices.trust', { conversation: NURSE, device: '555', trust });
            let answer;
            vi.spyOn(devicelists_v2.get(NURSE), 'fetchDevices')
                .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
                .mockResolvedValueOnce();

            const first = setTrust('trusted');
            await u.waitUntil(() => device.get('trusted') === constants.TRUSTED);
            await setTrust('untrusted');
            answer();
            await first;
            expect(device.get('trusted')).toBe(constants.UNTRUSTED);
            vi.restoreAllMocks();
        });

        it('keeps a device distrusted once its OMEMO 2 entry can be fetched', async () => {
            const params = { conversation: NURSE, device: '555', trust: 'untrusted' };
            const { versions } = await full.request('omemo.devices.trust', params);
            expect(versions).toHaveLength(1);

            V2_DEVICES[NURSE] = ['555'];
            const { devices } = await full.request('omemo.devices.list', { conversation: NURSE });
            expect(devices).toMatchObject([{ trust: 'untrusted', versions: [{}, { version: 'omemo2' }] }]);
        });

        it('resolves a contact by name', async () => {
            const { conversation } = await full.request('omemo.devices.list', { conversation: 'Juliet Capulet' });
            expect(conversation).toBe(JULIET);
        });

        it('says whether encryption is on for the conversation', async () => {
            const chat = await api.chats.get(JULIET, {}, true);
            await chat.initialized;
            chat.save('omemo_active', true);

            const { encrypted } = await full.request('omemo.devices.list', { conversation: JULIET });
            expect(encrypted).toBe(true);
            chat.save('omemo_active', false);
        });

        it('lets a restricted client read the devices, and not change their trust', async () => {
            const { devices } = await restricted.request('omemo.devices.list', { conversation: JULIET });
            expect(devices.map((d) => d.id)).toEqual(['555', '777']);

            await expect(
                restricted.request('omemo.devices.trust', { conversation: JULIET, device: '555', trust: 'trusted' }),
            ).rejects.toMatchObject({ code: ERRORS.ACCESS_DENIED });
            expect(_converse.state.devicelists.get({ jid: JULIET }).devices.get('555').get('trusted')).toBe(
                constants.UNDECIDED,
            );
        });

        it.each(['trusted', 'untrusted', 'undecided'])(
            'sets a device to %s at full access, for every OMEMO version it supports',
            async (trust) => {
                for (const device of ['555', '777']) {
                    const dto = await full.request('omemo.devices.trust', { conversation: JULIET, device, trust });
                    expect(dto).toMatchObject({ id: device, trust });
                }
                const { devices } = await full.request('omemo.devices.list', { conversation: JULIET });
                expect(devices.map((d) => d.trust)).toEqual([trust, trust]);

                const value = constants[trust.toUpperCase()];
                const { devicelists, devicelists_v2 } = _converse.state;
                const trustIn = (lists, id) => lists.get(JULIET).devices.get(id)?.get('trusted');
                expect(trustIn(devicelists, '555')).toBe(value);
                expect(trustIn(devicelists_v2, '555')).toBe(value);
                expect(trustIn(devicelists_v2, '777')).toBe(value);
            },
        );

        it('shows a device as undecided if its trust differs per OMEMO version', async () => {
            const { devicelists, devicelists_v2 } = _converse.state;
            const legacy = devicelists.get(JULIET).devices.get('555');
            const v2 = devicelists_v2.get(JULIET).devices.get('555');
            legacy.save('trusted', constants.UNTRUSTED);
            v2.save('trusted', constants.TRUSTED);
            const { devices } = await full.request('omemo.devices.list', { conversation: JULIET });
            expect(devices[0]).toMatchObject({
                id: '555',
                trust: 'undecided',
                versions: [{ trust: 'untrusted' }, { trust: 'trusted' }],
            });
            await full.request('omemo.devices.trust', { conversation: JULIET, device: '555', trust: 'undecided' });
        });

        it('keeps a device distrusted if it drops OMEMO 2, and lists it again after it was distrusted', async () => {
            const { devicelists, devicelists_v2 } = _converse.state;
            const v2 = devicelists_v2.get(JULIET).devices.get('555');
            pushV2Devices(JULIET, ['777']);
            await u.waitUntil(() => !v2.get('active'));
            // The web client sets the trust of only the entry it shows.
            devicelists.get(JULIET).devices.get('555').save('trusted', constants.UNTRUSTED);

            pushV2Devices(JULIET, ['555', '777']);
            await u.waitUntil(() => v2.get('active'));
            expect(v2.get('trusted')).toBe(constants.UNTRUSTED);
            await full.request('omemo.devices.trust', { conversation: JULIET, device: '555', trust: 'undecided' });
        });

        it("doesn't keep a device active that a list no longer has, if two lists come in together", async () => {
            const { devices } = _converse.state.devicelists_v2.get(JULIET);
            // The device is new to us at first, and known the second time.
            for (let i = 0; i < 2; i++) {
                const update = vi.spyOn(_converse.state.devicelists_v2.get(JULIET), 'updateDevices');
                pushV2Devices(JULIET, ['555', '777', '999']);
                pushV2Devices(JULIET, ['555', '777']);
                pushV2Devices(JULIET, ['555']);
                await u.waitUntil(() => update.mock.results.length === 3);
                await Promise.all(update.mock.results.map((result) => result.value));
                expect(devices.get('999').get('active')).toBe(false);
                expect(devices.get('777').get('active')).toBe(false);
                vi.restoreAllMocks();

                pushV2Devices(JULIET, ['555', '777']);
                await u.waitUntil(() => devices.get('777').get('active'));
            }
        });

        it("changes one version's trust even if OMEMO couldn't be initialized", async () => {
            const device = _converse.state.devicelists.get(JULIET).devices.get('555');
            vi.spyOn(api, 'waitUntil').mockReturnValue(new Promise(() => {}));
            api.omemo.devices.trust.set(JULIET, '555', constants.UNTRUSTED, OMEMO);
            expect(device.get('trusted')).toBe(constants.UNTRUSTED);
            vi.restoreAllMocks();
            await full.request('omemo.devices.trust', { conversation: JULIET, device: '555', trust: 'undecided' });
        });

        it('refuses a trust state it does not know, and a device the contact does not have', async () => {
            await expect(
                full.request('omemo.devices.trust', { conversation: JULIET, device: '555', trust: 'maybe' }),
            ).rejects.toMatchObject({ code: ERRORS.INVALID_PARAMS });
            await expect(
                full.request('omemo.devices.trust', { conversation: JULIET, device: '404', trust: 'trusted' }),
            ).rejects.toMatchObject({ code: ERRORS.NOT_FOUND });
        });
    });

    describe('messages', () => {
        it('are not encrypted for an untrusted device, whichever OMEMO versions it supports', async () => {
            const distrust = (device) =>
                full.request('omemo.devices.trust', { conversation: MERCUTIO, device, trust: 'untrusted' });
            await addDevice(MERCUTIO, '1', [OMEMO], await generateBundles());
            await addDevice(MERCUTIO, '2', [OMEMO, OMEMO2], await generateBundles());
            await addDevice(MERCUTIO, '3', [OMEMO2], await generateBundles());
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO], 2: [OMEMO2], 3: [OMEMO2] });

            await distrust('2');
            await distrust('3');
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO] });
        });

        it('are not encrypted for an untrusted device that starts to support OMEMO 2', async () => {
            const bundles = await generateBundles();
            await addDevice(MERCUTIO, '4', [OMEMO], bundles);
            await full.request('omemo.devices.trust', { conversation: MERCUTIO, device: '4', trust: 'untrusted' });

            pushV2Devices(MERCUTIO, ['2', '3', '4']);
            const v2 = await u.waitUntil(() => _converse.state.devicelists_v2.get(MERCUTIO).devices.get('4'));
            v2.save({ bundle: bundles[OMEMO2] });

            const { devices } = await full.request('omemo.devices.list', { conversation: MERCUTIO });
            expect(devices.find((d) => d.id === '4')).toMatchObject({
                trust: 'untrusted',
                versions: [{ version: 'legacy' }, { version: 'omemo2' }],
            });
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO] });
        });

        it('follow the trust set for one version, if the other has no bundle that could be shown', async () => {
            // As the web client does, for the only entry that it shows.
            const setTrust = (trust) => api.omemo.devices.trust.set(MERCUTIO, '5', trust, OMEMO);
            const bundles = await generateBundles();
            await addDevice(MERCUTIO, '5', [OMEMO, OMEMO2], { [OMEMO]: bundles[OMEMO] });
            const v2 = _converse.state.devicelists_v2.get(MERCUTIO).devices.get('5');

            await setTrust(constants.UNTRUSTED);
            expect(v2.get('trusted')).toBe(constants.UNTRUSTED);
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO] });

            // Its key hasn't been seen, so it isn't trusted, but it doesn't keep messages from the device either.
            await setTrust(constants.TRUSTED);
            expect(v2.get('trusted')).toBe(constants.UNDECIDED);
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO], 5: [OMEMO] });

            await setTrust(constants.UNTRUSTED);
            v2.save({ bundle: bundles[OMEMO2] });
            expect(await sendEncrypted(MERCUTIO)).toEqual({ 1: [OMEMO] });

            // Now that it has a bundle, its distrust can be lifted by itself.
            await setTrust(constants.TRUSTED);
            expect(v2.get('trusted')).toBe(constants.UNTRUSTED);
        });

        it('keeps an encrypted message it cannot read, with the reason, rather than leaving a gap', async () => {
            receiveEncryptedForSomeoneElse(JULIET);
            const { messages } = await u.waitUntil(async () => {
                const result = await full.request('messages.list', { conversation: JULIET });
                return result.messages.some((m) => m.encryption) ? result : null;
            });
            const message = messages.find((m) => m.encryption);

            expect(message).toMatchObject({
                from: JULIET,
                direction: 'incoming',
                body: null,
                encryption: {
                    scheme: 'omemo',
                    status: 'undecryptable',
                    error: expect.stringContaining('not encrypted for this device'),
                },
            });
        });

        it('refuses to send in an encrypted conversation when there is nothing to encrypt for', async () => {
            const chat = await api.chats.get(BENVOLIO, {}, true);
            await chat.initialized;
            chat.save('omemo_active', true);

            const sent_before = api.connection.get().sent_stanzas.length;
            const error = await full
                .request('messages.send', { to: BENVOLIO, body: 'Not in the clear' })
                .catch((e) => e);
            expect(error).toMatchObject({
                code: ERRORS.INTERNAL_ERROR,
                message: 'Nothing was sent: there are no OMEMO devices to encrypt for.',
                data: { code: 'no-omemo-devices' },
            });

            const plaintext = api.connection
                .get()
                .sent_stanzas.slice(sent_before)
                .filter((s) => s.nodeName === 'message' && s.querySelector('body')?.textContent === 'Not in the clear');
            expect(plaintext).toEqual([]);
            chat.save('omemo_active', false);
        });
    });

    describe('after a restart', () => {
        it('is the same device, and distrusts a device for every OMEMO version', async () => {
            const device_id = String(_converse.state.omemo_store.get('device_id'));
            // As an earlier version left it: no longer trusted for legacy OMEMO, but still sent messages via OMEMO 2.
            _converse.state.devicelists.get(JULIET).devices.get('555').save('trusted', constants.UNTRUSTED);
            await addDevice(JULIET, '888', [OMEMO, OMEMO2]);
            _converse.state.devicelists.get(JULIET).devices.get('888').save('trusted', constants.UNTRUSTED);
            _converse.state.devicelists_v2.get(JULIET).devices.get('888').save('trusted', constants.TRUSTED);
            _converse.state.omemo_store.save('distrust_copied', false);
            // This server has no PEP, so the bundle wasn't published, and that would now be tried again.
            _converse.state.omemo_store.save('bundle_published', true);
            // Outside of tests, the device lists are kept.
            vi.spyOn(u, 'shouldClearCache').mockReturnValue(false);
            stopAnswering();
            await daemon.daemon.stop();

            daemon.daemon = await start(daemon.config);
            stopAnswering = answerPubSub(api);
            await api.waitUntil('OMEMOInitialized');

            expect(String(_converse.state.omemo_store.get('device_id'))).toBe(device_id);
            vi.restoreAllMocks();
            const { devicelists_v2 } = _converse.state;
            expect(devicelists_v2.get(JULIET).devices.get('555').get('trusted')).toBe(constants.UNTRUSTED);
            // The user trusted this one's OMEMO 2 key, which stays that way.
            expect(devicelists_v2.get(JULIET).devices.get('888').get('trusted')).toBe(constants.TRUSTED);
        });
    });
});
