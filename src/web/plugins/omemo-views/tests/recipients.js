import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { Strophe, stx, u } = converse.env;

describe('An OMEMO encrypted message', function () {
    const NO_DEVICES = { code: 'no-omemo-devices' };
    const own_device = '482886413b977930064a5888b92134fe';
    const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
    const muc_jid = 'lounge@montague.lit';

    /**
     * Only the given devices have a bundle, the others can't be reached.
     * @param {string[]} reachable_ids
     */
    function mockBundles(_converse, reachable_ids) {
        vi.spyOn(_converse.exports.Device.prototype, 'getBundle').mockImplementation(async function () {
            if (!reachable_ids.includes(this.get('id'))) throw new Error('item-not-found');
            const bundle = {
                identity_key: btoa('identity'),
                signed_prekey: { id: 1, public_key: btoa('public'), signature: btoa('signature') },
                prekeys: [{ id: 1, key: btoa('prekey') }],
            };
            this.set('bundle', bundle);
            return bundle;
        });
    }

    /** Opens an encrypted chat with a contact that has one device, with id 555. */
    async function openChat(_converse, reachable_ids) {
        await mock.waitForRoster(_converse, 'current', 1);
        await mock.initializedOMEMO(_converse);
        await mock.openChatBoxFor(_converse, contact_jid);
        await mock.deviceListFetched(_converse, contact_jid, ['555']);
        mockBundles(_converse, reachable_ids);
        const { model } = _converse.chatboxviews.get(contact_jid);
        model.set('omemo_active', true);
        return model;
    }

    /**
     * Enters an encrypted groupchat.
     * @param {Object<string, string>} members - The device id of each of the other members, by nickname
     * @param {string[]} reachable_ids
     */
    async function openMUC(_converse, members, reachable_ids) {
        const features = ['http://jabber.org/protocol/muc', 'muc_membersonly', 'muc_nonanonymous'];
        await mock.openAndEnterMUC(_converse, muc_jid, 'romeo', features);
        await mock.initializedOMEMO(_converse);
        const { model } = _converse.chatboxviews.get(muc_jid);
        await u.waitUntil(() => model.get('omemo_supported'));
        model.set('omemo_active', true); // Joining members' device lists are only fetched if active

        for (const [nick, device_id] of Object.entries(members)) {
            const jid = `${nick}@montague.lit`;
            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence to="${_converse.jid}" from="${muc_jid}/${nick}" xmlns="jabber:client">
                        <x xmlns="${Strophe.NS.MUC_USER}">
                            <item affiliation="member" jid="${jid}/resource" role="participant"/>
                        </x>
                    </presence>`,
                ),
            );
            await mock.deviceListFetched(_converse, jid, [device_id]);
        }
        mockBundles(_converse, reachable_ids);
        return model;
    }

    /** @returns {Element[]} The messages sent, which includes chat states and markers */
    function getSentMessages(_converse) {
        return _converse.api.connection.get().sent_stanzas.filter((s) => s.nodeName === 'message');
    }

    /** @returns {string[]} The ids of the devices that the last message was encrypted for */
    function getRecipients(_converse) {
        const keys = getSentMessages(_converse).pop().querySelectorAll('encrypted header key');
        return Array.from(keys).map((key) => key.getAttribute('rid'));
    }

    afterEach(() => vi.restoreAllMocks());

    it(
        "is not sent if only our own other device can be reached, and not the contact's",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const model = await openChat(_converse, [own_device]);
            const count = getSentMessages(_converse).length;
            await expect(model.sendMessage({ body: 'Unreadable' })).rejects.toMatchObject(NO_DEVICES);
            expect(getSentMessages(_converse).length).toBe(count);
        }),
    );

    it(
        "is not sent if the contact's only device is untrusted",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const model = await openChat(_converse, [own_device, '555']);
            const { devices } = _converse.state.devicelists.get(contact_jid);
            devices.get('555').set('trusted', _converse.constants.UNTRUSTED);
            const count = getSentMessages(_converse).length;
            await expect(model.sendMessage({ body: 'Unreadable' })).rejects.toMatchObject(NO_DEVICES);
            expect(getSentMessages(_converse).length).toBe(count);

            // A chat state isn't sent either. An unhandled rejection would fail this run.
            const { getBundle } = _converse.exports.Device.prototype;
            getBundle.mockClear();
            model.set('chat_state', 'composing');
            await u.waitUntil(() => getBundle.mock.calls.length);
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(getSentMessages(_converse).length).toBe(count);
        }),
    );

    it(
        'is sent to our own other devices in a chat with ourselves',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 0);
            await mock.initializedOMEMO(_converse);
            mockBundles(_converse, [own_device]);
            const model = await _converse.api.chats.open(_converse.bare_jid);
            model.set('omemo_active', true);
            await model.sendMessage({ body: 'Note to self' });
            expect(getRecipients(_converse)).toEqual([own_device]);
        }),
    );

    it(
        'is sent to a groupchat only if another member can be reached',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const model = await openMUC(_converse, { juliet: '555', nurse: '556' }, [own_device, '555']);
            await model.sendMessage({ body: 'For Juliet' });
            expect(getRecipients(_converse).sort()).toEqual([own_device, '555']);

            const count = getSentMessages(_converse).length;
            const { devices } = _converse.state.devicelists.get('juliet@montague.lit');
            devices.get('555').set('trusted', _converse.constants.UNTRUSTED);
            await expect(model.sendMessage({ body: 'Unreadable' })).rejects.toMatchObject(NO_DEVICES);
            expect(getSentMessages(_converse).length).toBe(count);
        }),
    );

    it(
        "that isn't readable by other members doesn't stop a heartbeat to our own other device",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await openMUC(_converse, { juliet: '555' }, [own_device]);
            const conn = _converse.api.connection.get();
            const { key_and_tag, iv, payload } = await u.omemo.encryptMessage('From my phone');
            vi.spyOn(window.libomemo, 'mock_ratchet', 'get').mockReturnValue({
                counter: 53,
                key: new Uint8Array([5, 9, 9, 9]).buffer,
            });
            const count = getSentMessages(_converse).length;
            conn._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<message from="${muc_jid}/romeo" to="${conn.jid}" type="groupchat" id="1" xmlns="jabber:client">
                        <encrypted xmlns="${Strophe.NS.OMEMO}">
                            <header sid="${own_device}">
                                <key rid="${_converse.state.omemo_store.get('device_id')}">
                                    ${u.arrayBufferToBase64(key_and_tag)}
                                </key>
                                <iv>${iv}</iv>
                            </header>
                            <payload>${payload}</payload>
                        </encrypted>
                    </message>`,
                ),
            );
            await u.waitUntil(() => getSentMessages(_converse).length > count);
            expect(getRecipients(_converse)).toEqual([own_device]);
        }),
    );

    it(
        'is sent to our own other devices in a groupchat without other members',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const model = await openMUC(_converse, {}, [own_device]);
            await model.sendMessage({ body: 'Anyone here?' });
            expect(getRecipients(_converse)).toEqual([own_device]);

            // Another member counts, even if we don't know their JID
            model.occupants.create({ nick: 'juliet', affiliation: 'member' });
            await expect(model.sendMessage({ body: 'Unreadable' })).rejects.toMatchObject(NO_DEVICES);
        }),
    );
});
