import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { Strophe, sizzle, stx, u } = converse.env;

describe('The OMEMO module', function () {
    it(
        'adds methods for encrypting and decrypting messages via AES GCM',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const message = 'This message will be encrypted';
            await mock.waitForRoster(_converse, 'current', 1);
            const payload = await u.omemo.encryptMessage(message);
            const result = await u.omemo.decryptMessage(payload);
            expect(result).toBe(message);
        }),
    );

    it(
        'enables encrypted messages to be sent and received',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            await mock.openChatBoxFor(_converse, contact_jid);
            await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid, ['555']));
            await u.waitUntil(() => _converse.state.omemo_store);
            const devicelist = _converse.state.devicelists.get({ 'jid': contact_jid });
            await u.waitUntil(() => devicelist.devices.length === 1);

            const view = _converse.chatboxviews.get(contact_jid);
            view.model.set('omemo_active', true);

            await mock.setComposerText(view, 'This message will be encrypted');
            await mock.pressComposerKey(view, 'Enter');

            await u.waitUntil(() =>
                mock.bundleFetched(_converse, {
                    jid: contact_jid,
                    device_id: '555',
                    identity_key: '3333',
                    signed_prekey_id: '4223',
                    signed_prekey_public: '1111',
                    signed_prekey_sig: '2222',
                    prekeys: ['1001', '1002', '1003'],
                }),
            );
            await u.waitUntil(() =>
                mock.bundleFetched(_converse, {
                    jid: _converse.bare_jid,
                    device_id: '482886413b977930064a5888b92134fe',
                    identity_key: '300000',
                    signed_prekey_id: '4224',
                    signed_prekey_public: '100000',
                    signed_prekey_sig: '200000',
                    prekeys: ['1991', '1992', '1993'],
                }),
            );
            const sent_stanzas = _converse.api.connection.get().sent_stanzas;
            const sent_stanza = await u.waitUntil(
                () => sent_stanzas.filter((s) => sizzle('body', s).length).pop(),
                1000,
            );
            expect(sent_stanza).toEqualStanza(
                stx`<message from="romeo@montague.lit/orchard"
                        id="${sent_stanza.getAttribute('id')}"
                        to="mercutio@montague.lit"
                        type="chat"
                        xmlns="jabber:client">
                <body>This is an OMEMO encrypted message which your client doesn’t seem to support. Find more information on https://conversations.im/omemo</body>
                <request xmlns="urn:xmpp:receipts"/>
                <origin-id id="${sent_stanza.getAttribute('id')}" xmlns="urn:xmpp:sid:0"/>
                <encrypted xmlns="eu.siacs.conversations.axolotl">
                    <header sid="123456789">
                        <key rid="482886413b977930064a5888b92134fe">YzFwaDNSNzNYNw==</key>
                        <key rid="555">YzFwaDNSNzNYNw==</key>
                        <iv>${sent_stanza.querySelector('iv').textContent}</iv>
                    </header>
                    <payload>${sent_stanza.querySelector('payload').textContent}</payload>
                </encrypted>
                <store xmlns="urn:xmpp:hints"/>
                <encryption namespace="eu.siacs.conversations.axolotl" xmlns="urn:xmpp:eme:0"/>
            </message>`,
            );

            // Test reception of an encrypted message
            let obj = await u.omemo.encryptMessage('This is an encrypted message from the contact');
            // XXX: Normally the key will be encrypted via libsignal.
            // However, we're mocking libsignal in the tests, so we include it as plaintext in the message.
            let stanza = stx`<message from="${contact_jid}"
                        to="${_converse.api.connection.get().jid}"
                        type="chat"
                        id="${_converse.api.connection.get().getUniqueId()}"
                        xmlns="jabber:client">
                    <body>This is a fallback message</body>
                    <encrypted xmlns="${Strophe.NS.OMEMO}">
                        <header sid="555">
                            <key rid="${_converse.state.omemo_store.get('device_id')}">${u.arrayBufferToBase64(obj.key_and_tag)}</key>
                            <iv>${obj.iv}</iv>
                        </header>
                        <payload>${obj.payload}</payload>
                    </encrypted>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await new Promise((resolve) => view.model.messages.once('rendered', resolve));
            expect(view.model.messages.length).toBe(2);
            expect(view.querySelectorAll('.chat-msg__body')[1].textContent.trim()).toBe(
                'This is an encrypted message from the contact',
            );

            // #1193 Check for a received message without <body> tag
            obj = await u.omemo.encryptMessage('Another received encrypted message without fallback');
            stanza = stx`<message from="${contact_jid}"
                        to="${_converse.api.connection.get().jid}"
                        type="chat"
                        xmlns="jabber:client"
                        id="${_converse.api.connection.get().getUniqueId()}">
                    <encrypted xmlns="${Strophe.NS.OMEMO}">
                        <header sid="555">
                            <key rid="${_converse.state.omemo_store.get('device_id')}">${u.arrayBufferToBase64(obj.key_and_tag)}</key>
                            <iv>${obj.iv}</iv>
                        </header>
                        <payload>${obj.payload}</payload>
                    </encrypted>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await new Promise((resolve) => view.model.messages.once('rendered', resolve));
            await u.waitUntil(() => view.model.messages.length > 1);
            expect(view.model.messages.length).toBe(3);
            expect(view.querySelectorAll('.chat-msg__body')[2].textContent.trim()).toBe(
                'Another received encrypted message without fallback',
            );
        }),
    );

    it(
        'properly handles an already decrypted message being received again',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            await mock.openChatBoxFor(_converse, contact_jid);
            await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid, ['555']));
            await u.waitUntil(() => _converse.state.omemo_store);

            const view = _converse.chatboxviews.get(contact_jid);
            view.model.set('omemo_active', true);

            // Test reception of an encrypted message
            const msg_txt = 'This is an encrypted message from the contact';
            const obj = await u.omemo.encryptMessage(msg_txt);
            const id = _converse.api.connection.get().getUniqueId();
            let stanza = stx`
                <message from="${contact_jid}"
                         to="${_converse.api.connection.get().jid}"
                         type="chat"
                         id="${id}"
                         xmlns="jabber:client">
                    <body>This is a fallback message</body>
                    <encrypted xmlns="${Strophe.NS.OMEMO}">
                        <header sid="555">
                            <key rid="${_converse.state.omemo_store.get('device_id')}">${u.arrayBufferToBase64(obj.key_and_tag)}</key>
                            <iv>${obj.iv}</iv>
                        </header>
                        <payload>${obj.payload}</payload>
                    </encrypted>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            // Test reception of the same message, but the decryption fails.
            // The properly decrypted message should still show to the user.
            // See issue: https://github.com/conversejs/converse.js/issues/2733#issuecomment-1035493594
            stanza = stx`
                <message from="${contact_jid}"
                         to="${_converse.api.connection.get().jid}"
                         type="chat"
                         id="${id}"
                         xmlns="jabber:client">
                    <body>This is a fallback message</body>
                    <encrypted xmlns="${Strophe.NS.OMEMO}">
                        <header sid="555">
                            <key rid="${_converse.state.omemo_store.get('device_id')}">${u.arrayBufferToBase64(obj.key_and_tag)}</key>
                            <iv>${obj.iv}</iv>
                        </header>
                        <payload>${obj.payload}x</payload>
                    </encrypted>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            await u.waitUntil(() => view.querySelector('.chat-msg__text')?.textContent.trim() === msg_txt);

            expect(view.model.messages.length).toBe(1);
            const msg = view.model.messages.at(0);
            expect(msg.get('is_ephemeral')).toBe(false);
            expect(msg.getDisplayName()).toBe('Mercutio');
            expect(msg.get('is_error')).toBe(false);
        }),
    );

    it(
        'will create a new device based on a received carbon message',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.initializedOMEMO(
                _converse,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                [Strophe.NS.SID, 'http://jabber.org/protocol/pubsub#publish-options'],
            );

            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);

            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid));
            const my_devicelist = _converse.state.devicelists.get({ 'jid': _converse.bare_jid });
            expect(my_devicelist.devices.length).toBe(2);

            const stanza = stx`
            <iq from="${contact_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.api.connection.get().jid}"
                xmlns="jabber:server"
                type="result">
            <pubsub xmlns="http://jabber.org/protocol/pubsub">
                <items node="eu.siacs.conversations.axolotl.devicelist">
                    <item xmlns="http://jabber.org/protocol/pubsub">
                        <list xmlns="eu.siacs.conversations.axolotl">
                            <device id="555"/>
                        </list>
                    </item>
                </items>
            </pubsub>
        </iq>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            const omemo_store = await u.waitUntil(() => _converse.state.omemo_store);

            const contact_devicelist = _converse.state.devicelists.get({ 'jid': contact_jid });
            await u.waitUntil(() => contact_devicelist.devices.length === 1);

            const view = _converse.chatboxviews.get(contact_jid);
            view.model.set('omemo_active', true);

            // Test reception of an encrypted carbon message
            const obj = await u.omemo.encryptMessage('This is an encrypted carbon message from another device of mine');
            const carbon = stx`
            <message xmlns="jabber:client" to="romeo@montague.lit/orchard" from="romeo@montague.lit" type="chat">
                <sent xmlns="urn:xmpp:carbons:2">
                    <forwarded xmlns="urn:xmpp:forward:0">
                    <message xmlns="jabber:client"
                             from="romeo@montague.lit/gajim.HE02SW1L"
                             xml:lang="en"
                             to="${contact_jid}/gajim.0LATM5V2"
                             type="chat" id="87141781-61d6-4eb3-9a31-429935a61b76">

                        <archived xmlns="urn:xmpp:mam:tmp" by="romeo@montague.lit" id="1554033877043470"/>
                        <stanza-id xmlns="urn:xmpp:sid:0" by="romeo@montague.lit" id="1554033877043470"/>
                        <request xmlns="urn:xmpp:receipts"/>
                        <active xmlns="http://jabber.org/protocol/chatstates"/>
                        <origin-id xmlns="urn:xmpp:sid:0" id="87141781-61d6-4eb3-9a31-429935a61b76"/>
                        <encrypted xmlns="eu.siacs.conversations.axolotl">
                            <header sid="988349631">
                                <key rid="${omemo_store.get('device_id')}"
                                     prekey="true">${u.arrayBufferToBase64(obj.key_and_tag)}</key>
                                <iv>${obj.iv}</iv>
                            </header>
                            <payload>${obj.payload}</payload>
                        </encrypted>
                        <encryption xmlns="urn:xmpp:eme:0" namespace="eu.siacs.conversations.axolotl" name="OMEMO"/>
                        <store xmlns="urn:xmpp:hints"/>
                    </message>
                    </forwarded>
                </sent>
            </message>`;
            _converse.api.connection.get().IQ_stanzas = [];
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, carbon));

            // Remove one pre-key to exercise code that generates new ones.
            const prekeys = omemo_store.getPreKeys();
            omemo_store.removePreKey(Object.keys(prekeys)[9]);

            let prekey_ids = Object.keys(omemo_store.getPreKeys());
            expect(prekey_ids.length).toBe(99);
            expect(prekey_ids.includes('10')).toBe(false);

            // The message received is a prekey message, so missing prekeys are
            // generated and a new bundle published.
            iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            const result_iq = stx`
            <iq xmlns="jabber:client"
                from="${_converse.bare_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                type="result"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, result_iq));

            await new Promise((resolve) => view.model.messages.once('rendered', resolve));
            expect(view.model.messages.length).toBe(1);

            expect(view.querySelector('.chat-msg__text').textContent.trim()).toBe(
                'This is an encrypted carbon message from another device of mine',
            );

            expect(contact_devicelist.devices.length).toBe(1);

            // Check that the new device id has been added to my devices
            expect(my_devicelist.devices.length).toBe(3);
            expect(my_devicelist.devices.at(0).get('id')).toBe('482886413b977930064a5888b92134fe');
            expect(my_devicelist.devices.at(1).get('id')).toBe('123456789');
            expect(my_devicelist.devices.at(2).get('id')).toBe('988349631');
            expect(my_devicelist.devices.get('988349631').get('active')).toBe(true);

            await mock.setComposerText(view, 'This is an encrypted message from this device');
            await mock.pressComposerKey(view, 'Enter');
            iq_stanza = await u.waitUntil(() => mock.bundleIQRequestSent(_converse, _converse.bare_jid, '988349631'));
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="romeo@montague.lit" id="${iq_stanza.getAttribute('id')}" to="${_converse.bare_jid}" type="get" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.bundles:988349631"/>
                </pubsub>
            </iq>`,
            );

            prekey_ids = Object.keys(omemo_store.getPreKeys());
            expect(prekey_ids.length).toBe(100);
            expect(prekey_ids.includes('10')).toBe(true);
        }),
    );

    it(
        'can receive a PreKeySignalMessage',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            _converse.NUM_PREKEYS = 5; // Restrict to 5, otherwise the resulting stanza is too large to easily test
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';

            await u.waitUntil(() => mock.initializedOMEMO(_converse));
            const obj = await u.omemo.encryptMessage('This is an encrypted message from the contact');
            // XXX: Normally the key will be encrypted via libsignal.
            // However, we're mocking libsignal in the tests, so we include
            // it as plaintext in the message.
            const stanza = stx`<message from="${contact_jid}"
                to="${_converse.api.connection.get().jid}"
                xmlns="jabber:client"
                type="chat"
                id="qwerty">
            <body>This is a fallback message</body>
            <encrypted xmlns="${Strophe.NS.OMEMO}">
                <header sid="555">
                    <key prekey="true" rid="${_converse.state.omemo_store.get('device_id')}">
                        ${u.arrayBufferToBase64(obj.key_and_tag)}
                    </key>
                    <iv>${obj.iv}</iv>
                </header>
                <payload>${obj.payload}</payload>
            </encrypted>
        </message>`;

            const generateMissingPreKeys = _converse.state.omemo_store.generateMissingPreKeys;
            spyOn(_converse.state.omemo_store, 'generateMissingPreKeys').and.callFake(() => {
                // Since it's difficult to override
                // decryptPreKeyWhisperMessage, where a prekey will be
                // removed from the store, we do it here, before the
                // missing prekeys are generated.
                _converse.state.omemo_store.removePreKey(1);
                return generateMissingPreKeys.apply(_converse.state.omemo_store, arguments);
            });
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            await mock.deviceListFetched(_converse, contact_jid, ['555']);

            // XXX: the bundle gets published twice, we want to make sure
            // that we wait for the 2nd, so we clear all the already sent
            // stanzas.
            _converse.api.connection.get().IQ_stanzas = [];
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await u.waitUntil(() => _converse.state.omemo_store);
            const iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse), 1000);
            expect(iq_stanza).toEqualStanza(
                stx`<iq to="${_converse.bare_jid}" from="${_converse.bare_jid}" id="${iq_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <publish node="eu.siacs.conversations.axolotl.bundles:123456789">
                        <item>
                            <bundle xmlns="eu.siacs.conversations.axolotl">
                                <signedPreKeyPublic signedPreKeyId="0">${btoa('1234')}</signedPreKeyPublic>
                                <signedPreKeySignature>${btoa('11112222333344445555')}</signedPreKeySignature>
                                <identityKey>${btoa('1234')}</identityKey>
                                <prekeys>
                                    <preKeyPublic preKeyId="1">${btoa('1234')}</preKeyPublic>
                                    <preKeyPublic preKeyId="2">${btoa('1234')}</preKeyPublic>
                                    <preKeyPublic preKeyId="3">${btoa('1234')}</preKeyPublic>
                                    <preKeyPublic preKeyId="4">${btoa('1234')}</preKeyPublic>
                                    <preKeyPublic preKeyId="5">${btoa('1234')}</preKeyPublic>
                                </prekeys>
                            </bundle>
                        </item>
                    </publish>
                    <publish-options>
                        <x type="submit" xmlns="jabber:x:data">
                            <field type="hidden" var="FORM_TYPE">
                                <value>http://jabber.org/protocol/pubsub#publish-options</value>
                            </field>
                            <field var="pubsub#access_model">
                                <value>open</value>
                            </field>
                        </x>
                    </publish-options>
                </pubsub>
            </iq>`,
            );
            const own_device = _converse.state.devicelists
                .get(_converse.bare_jid)
                .devices.get(_converse.state.omemo_store.get('device_id'));
            expect(own_device.get('bundle').prekeys.length).toBe(5);
            expect(_converse.state.omemo_store.generateMissingPreKeys).toHaveBeenCalled();

            _converse.NUM_PREKEYS = 100;
        }),
    );

    it(
        'publishes our device and bundle on the first login of a brand-new account',
        mock.initConverse(converse, [], {}, async function (_converse) {
            // Regression test for #2985: on a brand-new account (no device list
            // on the server yet) the device list and bundle must be published
            // on the *first* login, and our own device must appear exactly once
            // (no phantom duplicate "other" devices).
            await mock.waitForRoster(_converse, 'current', 0);
            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );

            // The server has no device list for this fresh account, so respond
            // to the own device-list fetch with an empty list.
            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, _converse.bare_jid, []));
            expect(iq_stanza.querySelector('items').getAttribute('node')).toBe(
                'eu.siacs.conversations.axolotl.devicelist',
            );

            await u.waitUntil(() => _converse.state.omemo_store);

            // Our own device must be generated and added exactly once.
            const devicelist = _converse.state.devicelists.get(_converse.bare_jid);
            await u.waitUntil(() => devicelist.devices.length === 1);
            expect(devicelist.devices.at(0).get('id')).toBe('123456789');

            // The device list must be published to the server on this first login...
            iq_stanza = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            const published_ids = Array.from(iq_stanza.querySelectorAll('publish list device')).map((d) =>
                d.getAttribute('id'),
            );
            expect(published_ids).toEqual(['123456789']);
            _converse.api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq xmlns="jabber:client" from="${_converse.bare_jid}" id="${iq_stanza.getAttribute('id')}" to="${_converse.bare_jid}" type="result"/>`,
                    ),
                );

            // ...as must the bundle.
            iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            _converse.api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq xmlns="jabber:client" from="${_converse.bare_jid}" id="${iq_stanza.getAttribute('id')}" to="${_converse.bare_jid}" type="result"/>`,
                    ),
                );

            await _converse.api.waitUntil('OMEMOInitialized');

            // After initialization there must still be exactly one own device
            // (the user has no other devices connected), and it must have a bundle.
            expect(devicelist.devices.length).toBe(1);
            expect(devicelist.devices.at(0).get('id')).toBe('123456789');
            expect(devicelist.devices.at(0).get('bundle')).toBeTruthy();

            // Simulate a reload/re-login: a fresh store must reuse the persisted
            // device_id rather than generate a new one. Regenerating would leave
            // the original device in the published list and add a second, which
            // is the "phantom 2 other devices" symptom reported in #2985.
            const id = `converse.omemosession-${_converse.bare_jid}`;
            const reloaded_store = new _converse.exports.OMEMOStore({ id });
            u.initStorage(reloaded_store, id);
            await new Promise((resolve) => reloaded_store.fetch({ success: resolve, error: resolve }));
            expect(reloaded_store.get('device_id')).toBe('123456789');
        }),
    );

    it(
        'updates device lists based on PEP messages',
        mock.initConverse(converse, [], { 'allow_non_roster_messaging': true }, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);

            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';

            // Wait until own devices are fetched
            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, _converse.bare_jid));
            expect(iq_stanza).toEqualStanza(stx`
            <iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="romeo@montague.lit"
                    type="get"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist"/>
                </pubsub>
            </iq>`);

            let stanza = stx`
            <iq from="${_converse.bare_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                type="result"
                xmlns="jabber:client">
            <pubsub xmlns="http://jabber.org/protocol/pubsub">
                <items node="eu.siacs.conversations.axolotl.devicelist">
                    <item xmlns="http://jabber.org/protocol/pubsub"> <!-- TODO: must have an id attribute -->
                        <list xmlns="eu.siacs.conversations.axolotl">
                            <device id="555"/>
                        </list>
                    </item>
                </items>
            </pubsub>
        </iq>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await u.waitUntil(() => _converse.state.omemo_store);

            expect(_converse.chatboxes.length).toBe(1);
            expect(_converse.state.devicelists.length).toBe(1);

            const devicelist = _converse.state.devicelists.get(_converse.bare_jid);
            expect(devicelist.devices.length).toBe(2);
            expect(devicelist.devices.at(0).get('id')).toBe('555');
            expect(devicelist.devices.at(1).get('id')).toBe('123456789');
            iq_stanza = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));

            stanza = stx`
            <iq xmlns="jabber:client"
                from="${_converse.bare_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                type="result"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));

            stanza = stx`
            <iq xmlns="jabber:client"
                from="${_converse.bare_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                type="result"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await _converse.api.waitUntil('OMEMOInitialized');

            // A PEP message is received with a device list.
            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`
            <message xmlns="jabber:client"
                    from="${contact_jid}"
                    to="${_converse.bare_jid}"
                    type="headline"
                    id="update_01">
                <event xmlns="http://jabber.org/protocol/pubsub#event">
                    <items node="eu.siacs.conversations.axolotl.devicelist">
                        <item id="current">
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="1234"/>
                                <device id="4223"/>
                            </list>
                        </item>
                    </items>
                </event>
            </message>`,
                ),
            );

            // Since we haven't yet fetched any devices for this user, the
            // devicelist model for them isn't yet initialized.
            // It will be created and then automatically the devices will
            // be requested from the server via IQ stanza.
            //
            // This is perhaps a bit wasteful since we're already (AFIAK) getting the info we need
            // from the PEP headline message, but the code is simpler this way.
            await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid, ['1234', '4223']));

            await u.waitUntil(() => _converse.state.devicelists.length === 2);

            const list = _converse.state.devicelists.get(contact_jid);
            await list.initialized;
            await u.waitUntil(() => list.devices.length === 2);

            let devices = list.devices;
            expect(list.devices.length).toBe(2);
            expect(
                list.devices.models
                    .map((d) => d.attributes.id)
                    .sort()
                    .join(),
            ).toBe('1234,4223');

            stanza = stx`
                <message from="${contact_jid}"
                         to="${_converse.bare_jid}"
                         type="headline"
                         id="update_02"
                         xmlns="jabber:client">
                    <event xmlns="http://jabber.org/protocol/pubsub#event">
                        <items node="eu.siacs.conversations.axolotl.devicelist">
                            <item>
                                <list xmlns="eu.siacs.conversations.axolotl">
                                    <device id="4223"/>
                                    <device id="4224"/>
                                </list>
                            </item>
                        </items>
                    </event>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            expect(_converse.state.devicelists.length).toBe(2);
            await u.waitUntil(() => list.devices.length === 3);
            expect(
                devices.models
                    .map((d) => d.attributes.id)
                    .sort()
                    .join(),
            ).toBe('1234,4223,4224');
            expect(devices.get('1234').get('active')).toBe(false);
            expect(devices.get('4223').get('active')).toBe(true);
            expect(devices.get('4224').get('active')).toBe(true);

            // Check that own devicelist gets updated
            stanza = stx`
                <message from="${_converse.bare_jid}"
                         to="${_converse.bare_jid}"
                         type="headline"
                         id="update_03"
                         xmlns="jabber:client">
                    <event xmlns="http://jabber.org/protocol/pubsub#event">
                        <items node="eu.siacs.conversations.axolotl.devicelist">
                            <item>
                                <list xmlns="eu.siacs.conversations.axolotl">
                                    <device id="123456789"/>
                                    <device id="555"/>
                                    <device id="777"/>
                                </list>
                            </item>
                        </items>
                    </event>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            expect(_converse.state.devicelists.length).toBe(2);
            devices = _converse.state.devicelists.get(_converse.bare_jid).devices;
            await u.waitUntil(() => devices.length === 3);
            expect(
                devices.models
                    .map((d) => d.attributes.id)
                    .sort()
                    .join(),
            ).toBe('123456789,555,777');
            expect(devices.get('123456789').get('active')).toBe(true);
            expect(devices.get('555').get('active')).toBe(true);
            expect(devices.get('777').get('active')).toBe(true);

            _converse.api.connection.get().IQ_stanzas = [];

            // Check that own device gets re-added
            stanza = stx`
                <message from="${_converse.bare_jid}"
                         to="${_converse.bare_jid}"
                         type="headline"
                         id="update_04"
                         xmlns="jabber:client">
                    <event xmlns="http://jabber.org/protocol/pubsub#event">
                        <items node="eu.siacs.conversations.axolotl.devicelist">
                            <item>
                                <list xmlns="eu.siacs.conversations.axolotl">
                                    <device id="444"/>
                                </list>
                            </item>
                        </items>
                    </event>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            iq_stanza = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            // Check that our own device is added again, but that removed
            // devices are not added.
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="${_converse.bare_jid}"
                    to="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute(`id`)}" type="set" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <publish node="eu.siacs.conversations.axolotl.devicelist">
                        <item id="current">
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="123456789"/>
                                <device id="444"/>
                            </list>
                        </item>
                    </publish>
                    <publish-options>
                        <x type="submit" xmlns="jabber:x:data">
                            <field type="hidden" var="FORM_TYPE">
                                <value>http://jabber.org/protocol/pubsub#publish-options</value>
                            </field>
                            <field var="pubsub#access_model">
                                <value>open</value>
                            </field>
                        </x>
                    </publish-options>
                </pubsub>
            </iq>`,
            );
            expect(_converse.state.devicelists.length).toBe(2);
            devices = _converse.state.devicelists.get(_converse.bare_jid).devices;
            // The device id for this device (123456789) was also generated and added to the list,
            // which is why we have 2 devices now.
            expect(devices.length).toBe(4);
            expect(
                devices.models
                    .map((d) => d.attributes.id)
                    .sort()
                    .join(),
            ).toBe('123456789,444,555,777');
            expect(devices.get('123456789').get('active')).toBe(true);
            expect(devices.get('444').get('active')).toBe(true);
            expect(devices.get('555').get('active')).toBe(false);
            expect(devices.get('777').get('active')).toBe(false);
        }),
    );

    it(
        'updates device bundles based on PEP messages',
        mock.initConverse(converse, [], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current');

            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );

            const contact_jid = mock.cur_names[3].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, _converse.bare_jid));
            expect(iq_stanza).toEqualStanza(stx`
            <iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="romeo@montague.lit"
                    type="get"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist"/>
                </pubsub>
            </iq>`);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`
            <iq from="${contact_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                xmlns="jabber:client"
                type="result">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist">
                        <item xmlns="http://jabber.org/protocol/pubsub"> <!-- TODO: must have an id attribute -->
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="555"/>
                            </list>
                        </item>
                    </items>
                </pubsub>
            </iq>`,
                ),
            );

            await await u.waitUntil(() => _converse.state.omemo_store);
            expect(_converse.state.devicelists.length).toBe(1);
            const own_device_list = _converse.state.devicelists.get(_converse.bare_jid);
            expect(own_device_list.devices.length).toBe(2);
            expect(own_device_list.devices.at(0).get('id')).toBe('555');
            expect(own_device_list.devices.at(1).get('id')).toBe('123456789');
            iq_stanza = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            let stanza = stx`
                <iq from="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${_converse.bare_jid}"
                    type="result"
                    xmlns="jabber:client"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            stanza = stx`
                <iq from="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${_converse.bare_jid}"
                    type="result"
                    xmlns="jabber:client"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await _converse.api.waitUntil('OMEMOInitialized');

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`
            <message from="${contact_jid}"
                    to="${_converse.bare_jid}"
                    type="headline"
                    id="update_01"
                    xmlns="jabber:client">
                <event xmlns="http://jabber.org/protocol/pubsub#event">
                    <items node="eu.siacs.conversations.axolotl.bundles:1234">
                        <item>
                            <bundle xmlns="eu.siacs.conversations.axolotl">
                                <signedPreKeyPublic signedPreKeyId="4223">1111</signedPreKeyPublic>
                                <signedPreKeySignature>2222</signedPreKeySignature>
                                <identityKey>3333</identityKey>
                                <prekeys>
                                    <preKeyPublic preKeyId="1001"/>
                                    <preKeyPublic preKeyId="1002"/>
                                    <preKeyPublic preKeyId="1003"/>
                                </prekeys>
                            </bundle>
                        </item>
                    </items>
                </event>
            </message>`,
                ),
            );

            // Since we haven't yet fetched any devices for this user, the
            // devicelist model for them isn't yet initialized.
            // It will be created and then automatically the devices will
            // be requested from the server via IQ stanza.
            await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid, ['1234']));

            await u.waitUntil(() => _converse.state.devicelists.length === 2);
            const list = _converse.state.devicelists.get(contact_jid);
            await list.initialized;
            await u.waitUntil(() => list.devices.at(0).get('bundle'));
            let device = list.devices.at(0);
            expect(device.get('bundle').identity_key).toBe('3333');
            expect(device.get('bundle').signed_prekey.public_key).toBe('1111');
            expect(device.get('bundle').signed_prekey.id).toBe(4223);
            expect(device.get('bundle').signed_prekey.signature).toBe('2222');
            expect(device.get('bundle').prekeys.length).toBe(3);
            expect(device.get('bundle').prekeys[0].id).toBe(1001);
            expect(device.get('bundle').prekeys[1].id).toBe(1002);
            expect(device.get('bundle').prekeys[2].id).toBe(1003);

            stanza = stx`
                <message from="${contact_jid}"
                         to="${_converse.bare_jid}"
                         type="headline"
                         id="update_02"
                         xmlns="jabber:client">
                    <event xmlns="http://jabber.org/protocol/pubsub#event">
                        <items node="eu.siacs.conversations.axolotl.bundles:1234">
                            <item>
                                <bundle xmlns="eu.siacs.conversations.axolotl">
                                    <signedPreKeyPublic signedPreKeyId="4223">5555</signedPreKeyPublic>
                                    <signedPreKeySignature>6666</signedPreKeySignature>
                                    <identityKey>7777</identityKey>
                                    <prekeys>
                                        <preKeyPublic preKeyId="2001"/>
                                        <preKeyPublic preKeyId="2002"/>
                                        <preKeyPublic preKeyId="2003"/>
                                    </prekeys>
                                </bundle>
                            </item>
                        </items>
                    </event>
                </message>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            expect(_converse.state.devicelists.length).toBe(2);
            expect(list.devices.length).toBe(1);
            device = list.devices.at(0);

            await u.waitUntil(() => device.get('bundle').identity_key === '7777');
            expect(device.get('bundle').signed_prekey.public_key).toBe('5555');
            expect(device.get('bundle').signed_prekey.id).toBe(4223);
            expect(device.get('bundle').signed_prekey.signature).toBe('6666');
            expect(device.get('bundle').prekeys.length).toBe(3);
            expect(device.get('bundle').prekeys[0].id).toBe(2001);
            expect(device.get('bundle').prekeys[1].id).toBe(2002);
            expect(device.get('bundle').prekeys[2].id).toBe(2003);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`
                    <message from="${_converse.bare_jid}"
                             to="${_converse.bare_jid}"
                             type="headline"
                             id="update_03"
                             xmlns="jabber:client">
                        <event xmlns="http://jabber.org/protocol/pubsub#event">
                            <items node="eu.siacs.conversations.axolotl.bundles:555">
                                <item>
                                    <bundle xmlns="eu.siacs.conversations.axolotl">
                                        <signedPreKeyPublic signedPreKeyId="9999">8888</signedPreKeyPublic>
                                        <signedPreKeySignature>3333</signedPreKeySignature>
                                        <identityKey>1111</identityKey>
                                        <prekeys>
                                            <preKeyPublic preKeyId="3001"/>
                                            <preKeyPublic preKeyId="3002"/>
                                            <preKeyPublic preKeyId="3003"/>
                                        </prekeys>
                                    </bundle>
                                </item>
                            </items>
                        </event>
                    </message>`,
                ),
            );

            expect(_converse.state.devicelists.length).toBe(2);
            expect(own_device_list.devices.length).toBe(2);
            expect(own_device_list.devices.at(0).get('id')).toBe('555');
            expect(own_device_list.devices.at(1).get('id')).toBe('123456789');
            device = own_device_list.devices.at(0);
            await u.waitUntil(() => device.get('bundle')?.identity_key === '1111');
            expect(device.get('bundle').signed_prekey.public_key).toBe('8888');
            expect(device.get('bundle').signed_prekey.id).toBe(9999);
            expect(device.get('bundle').signed_prekey.signature).toBe('3333');
            expect(device.get('bundle').prekeys.length).toBe(3);
            expect(device.get('bundle').prekeys[0].id).toBe(3001);
            expect(device.get('bundle').prekeys[1].id).toBe(3002);
            expect(device.get('bundle').prekeys[2].id).toBe(3003);
        }),
    );

    it(
        'publishes a bundle with which an encrypted session can be created',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );

            _converse.NUM_PREKEYS = 2; // Restrict to 2, otherwise the resulting stanza is too large to easily test

            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await u.waitUntil(() =>
                mock.deviceListFetched(_converse, _converse.bare_jid, ['482886413b977930064a5888b92134fe']),
            );

            expect(_converse.state.devicelists.length).toBe(1);
            await mock.openChatBoxFor(_converse, contact_jid);
            let iq_stanza = await mock.ownDeviceHasBeenPublished(_converse);
            let stanza = stx`<iq from="${_converse.bare_jid}"
                        xmlns="jabber:server"
                        id="${iq_stanza.getAttribute('id')}"
                        to="${_converse.bare_jid}" type="result"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            iq_stanza = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="${_converse.bare_jid}"
                    to="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <publish node="eu.siacs.conversations.axolotl.bundles:123456789">
                        <item>
                            <bundle xmlns="eu.siacs.conversations.axolotl">
                                <signedPreKeyPublic signedPreKeyId="0">${btoa('1234')}</signedPreKeyPublic>
                                    <signedPreKeySignature>${btoa('11112222333344445555')}</signedPreKeySignature>
                                    <identityKey>${btoa('1234')}</identityKey>
                                <prekeys>
                                    <preKeyPublic preKeyId="1">${btoa('1234')}</preKeyPublic>
                                    <preKeyPublic preKeyId="2">${btoa('1234')}</preKeyPublic>
                                </prekeys>
                            </bundle>
                        </item>
                    </publish>
                    <publish-options>
                        <x type="submit" xmlns="jabber:x:data">
                            <field type="hidden" var="FORM_TYPE">
                                <value>http://jabber.org/protocol/pubsub#publish-options</value>
                            </field>
                            <field var="pubsub#access_model">
                                <value>open</value>
                            </field>
                        </x>
                    </publish-options>
                </pubsub>
            </iq>`,
            );

            stanza = stx`
                <iq from="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${_converse.bare_jid}"
                    type="result"
                    xmlns="jabber:client"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await _converse.api.waitUntil('OMEMOInitialized');

            _converse.NUM_PREKEYS = 100;
        }),
    );

    it(
        'adds a toolbar button for starting an encrypted chat session',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );

            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';

            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, _converse.bare_jid));
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="romeo@montague.lit"
                    type="get"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist"/>
                </pubsub>
            </iq>`,
            );

            let stanza = stx`<iq from="${_converse.bare_jid}"
                            xmlns="jabber:client"
                            id="${iq_stanza.getAttribute('id')}"
                            to="${_converse.bare_jid}" type="result">
            <pubsub xmlns="http://jabber.org/protocol/pubsub">
                <items node="eu.siacs.conversations.axolotl.devicelist">
                    <item xmlns="http://jabber.org/protocol/pubsub">
                        <list xmlns="eu.siacs.conversations.axolotl">
                            <device id="482886413b977930064a5888b92134fe"/>
                        </list>
                    </item>
                </items>
            </pubsub>
        </iq>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await u.waitUntil(() => _converse.state.omemo_store);
            expect(_converse.state.devicelists.length).toBe(1);
            let devicelist = _converse.state.devicelists.get(_converse.bare_jid);
            expect(devicelist.devices.length).toBe(2);
            expect(devicelist.devices.at(0).get('id')).toBe('482886413b977930064a5888b92134fe');
            expect(devicelist.devices.at(1).get('id')).toBe('123456789');
            // Check that own device was published
            iq_stanza = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="${_converse.bare_jid}"
                    to="${_converse.bare_jid}"
                    id="${iq_stanza.getAttribute(`id`)}" type="set" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <publish node="eu.siacs.conversations.axolotl.devicelist">
                        <item id="current">
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="482886413b977930064a5888b92134fe"/>
                                <device id="123456789"/>
                            </list>
                        </item>
                    </publish>
                    <publish-options>
                        <x type="submit" xmlns="jabber:x:data">
                            <field type="hidden" var="FORM_TYPE">
                                <value>http://jabber.org/protocol/pubsub#publish-options</value>
                            </field>
                            <field var="pubsub#access_model">
                                <value>open</value>
                            </field>
                        </x>
                    </publish-options>
                </pubsub>
            </iq>`,
            );

            stanza = stx`<iq from="${_converse.bare_jid}"
                         id="${iq_stanza.getAttribute('id')}"
                         to="${_converse.bare_jid}"
                         type="result"
                         xmlns="jabber:server"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            const iq_el = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            expect(iq_el.getAttributeNames().sort().join()).toBe(['to', 'from', 'id', 'type', 'xmlns'].sort().join());
            expect(iq_el.querySelector('prekeys').childNodes.length).toBe(100);

            const signed_prekeys = iq_el.querySelectorAll('signedPreKeyPublic');
            expect(signed_prekeys.length).toBe(1);
            const signed_prekey = signed_prekeys[0];
            expect(signed_prekey.getAttribute('signedPreKeyId')).toBe('0');
            expect(iq_el.querySelectorAll('signedPreKeySignature').length).toBe(1);
            expect(iq_el.querySelectorAll('identityKey').length).toBe(1);

            stanza = stx`<iq xmlns="jabber:server"
                 from="${_converse.bare_jid}"
                 id="${iq_el.getAttribute('id')}"
                 to="${_converse.bare_jid}"
                 type="result"/>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            await _converse.api.waitUntil('OMEMOInitialized', 1000);
            await mock.openChatBoxFor(_converse, contact_jid);

            iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid));
            expect(iq_stanza).toEqualStanza(
                stx`<iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${contact_jid}" type="get" xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist"/>
                </pubsub>
            </iq>`,
            );

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq from="${contact_jid}"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${_converse.bare_jid}"
                    type="result"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist">
                        <item xmlns="http://jabber.org/protocol/pubsub">
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="368866411b877c30064a5f62b917cffe"/>
                                <device id="3300659945416e274474e469a1f0154c"/>
                                <device id="4e30f35051b7b8b42abe083742187228"/>
                                <device id="ae890ac52d0df67ed7cfdf51b644e901"/>
                            </list>
                        </item>
                    </items>
                </pubsub>
            </iq>`,
                ),
            );

            devicelist = _converse.state.devicelists.get(contact_jid);
            await u.waitUntil(() => devicelist.devices.length);
            expect(_converse.state.devicelists.length).toBe(2);
            devicelist = _converse.state.devicelists.get(contact_jid);
            expect(devicelist.devices.length).toBe(4);
            expect(devicelist.devices.at(0).get('id')).toBe('368866411b877c30064a5f62b917cffe');
            expect(devicelist.devices.at(1).get('id')).toBe('3300659945416e274474e469a1f0154c');
            expect(devicelist.devices.at(2).get('id')).toBe('4e30f35051b7b8b42abe083742187228');
            expect(devicelist.devices.at(3).get('id')).toBe('ae890ac52d0df67ed7cfdf51b644e901');
            await u.waitUntil(() => _converse.chatboxviews.get(contact_jid).querySelector('.chat-toolbar'));
            const view = _converse.chatboxviews.get(contact_jid);
            const toolbar = view.querySelector('.chat-toolbar');
            expect(view.model.get('omemo_active')).toBe(undefined);
            const toggle = toolbar.querySelector('.toggle-omemo');
            expect(toggle === null).toBe(false);
            expect(u.hasClass('fa-unlock', toggle.querySelector('converse-icon'))).toBe(true);
            expect(u.hasClass('fa-lock', toggle.querySelector('.converse-icon'))).toBe(false);
            toolbar.querySelector('.toggle-omemo').click();
            expect(view.model.get('omemo_active')).toBe(true);

            await u.waitUntil(() => u.hasClass('fa-lock', toolbar.querySelector('.toggle-omemo converse-icon')));
            let icon = toolbar.querySelector('.toggle-omemo converse-icon');
            expect(u.hasClass('fa-unlock', icon)).toBe(false);
            expect(u.hasClass('fa-lock', icon)).toBe(true);

            await mock.setComposerText(view, 'This message will be sent encrypted');
            await mock.pressComposerKey(view, 'Enter');

            view.model.save({ 'omemo_supported': false });
            await u.waitUntil(() => toolbar.querySelector('.toggle-omemo')?.dataset.disabled === 'true');
            icon = await u.waitUntil(() => toolbar.querySelector('.toggle-omemo converse-icon'));
            expect(u.hasClass('fa-lock', icon)).toBe(false);
            expect(u.hasClass('fa-unlock', icon)).toBe(true);

            view.model.save({ 'omemo_supported': true });
            await u.waitUntil(() => toolbar.querySelector('.toggle-omemo')?.dataset.disabled === 'false');
            icon = toolbar.querySelector('.toggle-omemo converse-icon');
            expect(u.hasClass('fa-lock', icon)).toBe(false);
            expect(u.hasClass('fa-unlock', icon)).toBe(true);
        }),
    );

    it(
        "doesn't add the OMEMO toolbar button on an untrusted device",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';

            // Simulate being logged in on an untrusted (e.g. public) device.
            // OMEMO requires persistent storage of the key material, so the lock
            // must never be offered, otherwise it can be toggled into a state
            // that can never actually encrypt. See #2336.
            _converse.state.config.save({ trusted: false });

            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            const toolbar = await u.waitUntil(() => view.querySelector('.chat-toolbar'));
            // Wait until the toolbar has actually rendered its buttons.
            await u.waitUntil(() => toolbar.querySelector('button'));

            expect(toolbar.querySelector('.toggle-omemo')).toBe(null);
            expect(view.model.get('omemo_supported')).toBe(false);
        }),
    );

    it(
        'remembers the encryption state after the chat is closed and reopened',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            await mock.openChatBoxFor(_converse, contact_jid);
            await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid, ['555']));

            const view = _converse.chatboxviews.get(contact_jid);
            await u.waitUntil(() => view.model.get('omemo_supported'));

            // Enable encryption via the toolbar toggle.
            const toolbar = await u.waitUntil(() => view.querySelector('.chat-toolbar'));
            const toggle = await u.waitUntil(() => toolbar.querySelector('.toggle-omemo'));
            toggle.click();
            expect(view.model.get('omemo_active')).toBe(true);

            // Close the chat (as the user "leaving" it would). This removes the
            // chatbox, and its `omemo_active` flag, from browserStorage.
            view.model.close();
            await u.waitUntil(() => !_converse.chatboxes.get(contact_jid));

            // Reopen the chat with the same contact: the previously enabled
            // encryption state should be remembered. See #1472.
            await mock.openChatBoxFor(_converse, contact_jid);
            const reopened = _converse.chatboxviews.get(contact_jid);
            await u.waitUntil(() => reopened.model.get('omemo_supported'));
            await u.waitUntil(() => reopened.model.get('omemo_active') === true);
            expect(reopened.model.get('omemo_active')).toBe(true);
        }),
    );

    it(
        "restores the encryption state if the contact's device list can't be fetched",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            u.omemo.setOMEMOActiveState(contact_jid, true);
            await mock.openChatBoxFor(_converse, contact_jid);

            // Their server returns an error, also when we try again.
            const conn = _converse.api.connection.get();
            const selector = 'items[node="eu.siacs.conversations.axolotl.devicelist"]';
            const getRequests = () =>
                conn.IQ_stanzas.filter((iq) => iq.getAttribute('to') === contact_jid && iq.querySelector(selector));
            const { model } = _converse.chatboxviews.get(contact_jid);
            const answered = new Set();
            await u.waitUntil(() => {
                getRequests()
                    .filter((iq) => !answered.has(iq))
                    .forEach((iq) => {
                        answered.add(iq);
                        conn._dataRecv(
                            mock.createRequest(
                                _converse,
                                stx`<iq from="${contact_jid}" to="${conn.jid}" type="error" xmlns="jabber:client"
                                        id="${iq.getAttribute('id')}">
                                    <error type="wait"><internal-server-error xmlns="${Strophe.NS.STANZAS}"/></error>
                                </iq>`,
                            ),
                        );
                    });
                // The support check asks for the OMEMO 2 list once it's done with this one.
                return answered.size >= 2 && _converse.state.devicelists_v2.get(contact_jid);
            });
            await _converse.state.devicelists_v2.get(contact_jid).initialized;
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(model.get('omemo_active')).toBe(true);
            // So that the user can still switch it off
            expect(model.get('omemo_supported')).toBe(true);
        }),
    );

    it(
        "encrypts what's sent before the contact's device list has arrived",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            u.omemo.setOMEMOActiveState(contact_jid, true);

            const model = await _converse.api.chats.open(contact_jid);
            model.sendMessage({ body: 'secret' }).catch(() => {});
            await mock.deviceListFetched(_converse, contact_jid);
            const message = await u.waitUntil(() => model.messages.at(0));
            expect(message.get('is_encrypted')).toBe(true);
            expect(message.get('plaintext')).toBe('secret');
        }),
    );

    it(
        "sends unencrypted with omemo_default only once it's known that the contact doesn't support OMEMO",
        mock.initConverse(converse, ['chatBoxesFetched'], { omemo_default: true }, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);

            const model = await _converse.api.chats.open(contact_jid);
            const sending = model.sendMessage({ body: 'hello' });
            await mock.deviceListFetched(_converse, contact_jid);
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(model.messages.length).toBe(0);

            await mock.deviceListFetched(_converse, contact_jid, []);
            const message = await sending;
            expect(message.get('is_encrypted')).toBeFalsy();
            expect(message.get('body')).toBe('hello');
        }),
    );

    it(
        'is set up after reconnecting if the connection dropped during the setup',
        mock.initConverse(converse, ['chatBoxesFetched'], { auto_reconnect: true }, async function (_converse) {
            const { api, bare_jid } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.waitUntilDiscoConfirmed(
                _converse,
                bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );
            await mock.deviceListFetched(_converse, bare_jid);
            const reconnect = mock.dropConnection(_converse);
            // The interrupted setup has created our own device
            await u.waitUntil(() => _converse.state.omemo_store?.get('device_id'));
            api.connection.get().IQ_stanzas = [];

            await reconnect();
            await mock.initializedOMEMO(_converse);
            const { devices } = _converse.state.devicelists.get(bare_jid);
            expect(devices.pluck('id').sort()).toEqual(['123456789', '482886413b977930064a5888b92134fe']);
        }),
    );

    it(
        'publishes our keys after reconnecting if the connection dropped before that',
        mock.initConverse(converse, ['chatBoxesFetched'], { auto_reconnect: true }, async function (_converse) {
            const { api, bare_jid } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            // We don't know yet whether our server supports PEP
            await mock.deviceListFetched(_converse, bare_jid, ['111']);
            await u.waitUntil(() => _converse.state.omemo_store?.get('signed_prekey'));
            const reconnect = mock.dropConnection(_converse);
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(_converse.promises.OMEMOInitialized.isPending).toBe(true);
            expect(_converse.state.omemo_store.get('bundle_published')).toBeFalsy();
            api.connection.get().IQ_stanzas = [];

            await reconnect();
            await mock.waitUntilDiscoConfirmed(
                _converse,
                bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );
            await mock.deviceListFetched(_converse, bare_jid, ['111']);
            await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            const iq = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            expect([...iq.querySelectorAll('device')].map((d) => d.getAttribute('id')).sort()).toEqual([
                '111',
                '123456789',
            ]);
        }),
    );

    it(
        "keeps our other devices on the server's list if we can't fetch it",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api, bare_jid } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.waitUntilDiscoConfirmed(
                _converse,
                bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );
            const iq = await mock.deviceListFetched(_converse, bare_jid);
            const conn = api.connection.get();
            conn._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq from="${bare_jid}" to="${conn.jid}" type="error" xmlns="jabber:client"
                            id="${iq.getAttribute('id')}">
                        <error type="wait"><internal-server-error xmlns="${Strophe.NS.STANZAS}"/></error>
                    </iq>`,
                ),
            );
            await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            expect(mock.ownDeviceHasBeenPublished(_converse)).toBeUndefined();

            // It's put on the list after a reload, along with the others
            const { devicelists } = _converse.state;
            await u.waitUntil(() => devicelists.get(bare_jid).get('is_unlisted'));
            const { DeviceList } = _converse.exports;
            conn.IQ_stanzas = [];
            const reloaded = new DeviceList(devicelists.get(bare_jid).toJSON(), { collection: devicelists });
            await mock.deviceListFetched(_converse, bare_jid, ['111']);
            await reloaded.initialized;
            const publish_iq = await u.waitUntil(() => mock.ownDeviceHasBeenPublished(_converse));
            expect([...publish_iq.querySelectorAll('device')].map((d) => d.getAttribute('id')).sort()).toEqual([
                '111',
                '123456789',
            ]);
        }),
    );

    it(
        "doesn't encrypt for a public groupchat with omemo_default while OMEMO is being set up",
        mock.initConverse(converse, ['chatBoxesFetched'], { omemo_default: true }, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const muc = await mock.openAndEnterMUC(_converse, 'lounge@montague.lit', 'romeo', [
                'http://jabber.org/protocol/muc',
                'muc_open',
                'muc_semianonymous',
                'muc_public',
            ]);
            expect(_converse.promises.OMEMOInitialized.isPending).toBe(true);
            const message = await muc.sendMessage({ body: 'hello' });
            expect(message.get('is_encrypted')).toBeFalsy();
            expect(message.get('send_status')).toBeFalsy();
        }),
    );

    it(
        "doesn't send reactions and messages in the clear on the word of an earlier session",
        mock.initConverse(converse, ['chatBoxesFetched'], { omemo_default: true }, async function (_converse) {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.initializedOMEMO(_converse);
            // Stored when the contact didn't support OMEMO yet
            const chat = await api.chats.create(contact_jid, { omemo_active: false, omemo_supported: false });
            const message = await chat.createMessage({
                body: 'Hi',
                from: contact_jid,
                msgid: 'm1',
                sender: 'them',
                type: 'chat',
            });
            const conn = api.connection.get();
            const getSent = () => conn.sent_stanzas.filter((s) => s.matches?.(`message[to="${contact_jid}"]`));

            api.reactions.send(message, ['👎']).catch(() => {});
            api.reactions.send(message, ['👍']).catch(() => {});
            chat.sendMessage({ body: 'secret' }).catch(() => {});
            await mock.deviceListFetched(_converse, contact_jid);
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(getSent().filter((s) => s.querySelector('reactions, body'))).toEqual([]);

            await mock.deviceListFetched(_converse, contact_jid, ['555']);
            const own = await u.waitUntil(() => chat.messages.findWhere({ sender: 'me' }));
            expect(own.get('is_encrypted')).toBe(true);
            expect(getSent().filter((s) => s.querySelector('reactions'))).toEqual([]);
        }),
    );

    it(
        "refuses to send to an encrypted chat if OMEMO couldn't be set up",
        mock.initConverse(converse, ['chatBoxesFetched'], { omemo_default: true }, async function (_converse) {
            const { api, bare_jid } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.waitUntilDiscoConfirmed(
                _converse,
                bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );
            await mock.deviceListFetched(_converse, bare_jid, []);

            const chat = await api.chats.open(contact_jid);
            const sending = chat.sendMessage({ body: 'secret' }).catch((e) => e);

            const iq = await u.waitUntil(() => mock.bundleHasBeenPublished(_converse));
            const conn = api.connection.get();
            conn._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq from="${bare_jid}" to="${conn.jid}" type="error" xmlns="jabber:client"
                            id="${iq.getAttribute('id')}">
                        <error type="cancel"><not-allowed xmlns="${Strophe.NS.STANZAS}"/></error>
                    </iq>`,
                ),
            );
            expect((await sending).code).toBe('omemo-encrypt-failed');
            expect(conn.sent_stanzas.some((s) => s.matches?.('message') && s.querySelector('body'))).toBe(false);
            // So that the user can still switch it off
            expect(chat.get('omemo_supported')).toBe(true);
        }),
    );

    it(
        'shows OMEMO device fingerprints in the user details modal',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitUntilBlocklistInitialized(_converse);
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.waitUntilDiscoConfirmed(
                _converse,
                _converse.bare_jid,
                [{ 'category': 'pubsub', 'type': 'pep' }],
                ['http://jabber.org/protocol/pubsub#publish-options'],
            );

            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            // We simply emit, to avoid doing all the setup work
            _converse.api.trigger('OMEMOInitialized');

            const view = _converse.chatboxviews.get(contact_jid);
            const show_modal_button = view.querySelector('.show-user-details-modal');
            show_modal_button.click();
            const modal = _converse.api.modal.get('converse-user-details-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            let iq_stanza = await u.waitUntil(() => mock.deviceListFetched(_converse, contact_jid));
            expect(iq_stanza).toEqualStanza(stx`
            <iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="mercutio@montague.lit"
                    type="get"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="eu.siacs.conversations.axolotl.devicelist"/></pubsub>
            </iq>`);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq from="${contact_jid}"
                    id="${iq_stanza.getAttribute('id')}"
                    to="${_converse.bare_jid}"
                    xmlns="jabber:client"
                    type="result">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.devicelist">
                        <item xmlns="http://jabber.org/protocol/pubsub">
                            <list xmlns="eu.siacs.conversations.axolotl">
                                <device id="555"/>
                            </list>
                        </item>
                    </items>
                </pubsub>
            </iq>`,
                ),
            );

            await u.waitUntil(() => u.isVisible(modal), 1000);

            iq_stanza = await u.waitUntil(() => mock.bundleIQRequestSent(_converse, contact_jid, '555'));
            expect(iq_stanza).toEqualStanza(stx`
            <iq from="romeo@montague.lit"
                    id="${iq_stanza.getAttribute('id')}"
                    to="mercutio@montague.lit"
                    type="get"
                    xmlns="jabber:client">
                <pubsub xmlns="http://jabber.org/protocol/pubsub">
                    <items node="eu.siacs.conversations.axolotl.bundles:555"/>
                </pubsub>
            </iq>`);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq from="${contact_jid}"
                id="${iq_stanza.getAttribute('id')}"
                to="${_converse.bare_jid}"
                xmlns="jabber:client"
                type="result">
            <pubsub xmlns="http://jabber.org/protocol/pubsub">
                <items node="eu.siacs.conversations.axolotl.bundles:555">
                    <item>
                        <bundle xmlns="eu.siacs.conversations.axolotl">
                            <signedPreKeyPublic signedPreKeyId="4223">${btoa('1111')}</signedPreKeyPublic>
                            <signedPreKeySignature>${btoa('2222')}</signedPreKeySignature>
                            <identityKey>${'BQmHEOHjsYm3w5M8VqxAtqJmLCi7CaxxsdZz6G0YpuMI'}</identityKey>
                            <prekeys>
                                <preKeyPublic preKeyId="1">${btoa('1001')}</preKeyPublic>
                                <preKeyPublic preKeyId="2">${btoa('1002')}</preKeyPublic>
                                <preKeyPublic preKeyId="3">${btoa('1003')}</preKeyPublic>
                            </prekeys>
                        </bundle>
                    </item>
                </items>
            </pubsub>
        </iq>`,
                ),
            );

            // Open the OMEMO tab
            modal.querySelector('.nav-item #omemo-tab').click();

            await u.waitUntil(() => modal.querySelectorAll('.fingerprints .fingerprint').length);
            expect(modal.querySelectorAll('.fingerprints .fingerprint').length).toBe(1);
            const el = modal.querySelector('.fingerprints .fingerprint');
            expect(el.textContent.trim()).toBe(
                u.omemo.formatFingerprint(
                    u.arrayBufferToHex(u.base64ToArrayBuffer('BQmHEOHjsYm3w5M8VqxAtqJmLCi7CaxxsdZz6G0YpuMI')),
                ),
            );
            expect(modal.querySelectorAll('input[type="radio"]').length).toBe(2);

            const devicelist = _converse.state.devicelists.get(contact_jid);
            expect(devicelist.devices.get('555').get('trusted')).toBe(0);

            let trusted_radio = modal.querySelector('input[type="radio"][name="555"][value="1"]');
            expect(trusted_radio.checked).toBe(true);

            let untrusted_radio = modal.querySelector('input[type="radio"][name="555"][value="-1"]');
            expect(untrusted_radio.checked).toBe(false);

            // Test that the device can be set to untrusted
            untrusted_radio.click();
            trusted_radio = document.querySelector('input[type="radio"][name="555"][value="1"]');

            await u.waitUntil(() => !trusted_radio.hasAttribute('checked'));
            await u.waitUntil(() => devicelist.devices.get('555').get('trusted') === -1);

            untrusted_radio = document.querySelector('input[type="radio"][name="555"][value="-1"]');
            expect(untrusted_radio.hasAttribute('checked')).toBe(true);

            trusted_radio.click();
            await u.waitUntil(() => devicelist.devices.get('555').get('trusted') === 1);
        }),
    );
});
