import converse from '../../../dist/converse-headless.js';
import mock from '../../../tests/mock.js';

const { stx } = converse.env;

describe('A ChatBox', function () {
    it(
        'is created once when several messages that need it arrive together',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 2);
            const { api, state } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const other_jid = mock.cur_names[1].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const [chat, chats] = await Promise.all([
                api.chats.get(jid, {}, true),
                api.chats.get([other_jid, jid], { hidden: true }, true),
            ]);
            expect(chat).toBe(state.chatboxes.get(jid));
            expect(chats[1]).toBe(chat);
            expect(chats.map((c) => c.get('jid'))).toEqual([other_jid, jid]);

            // Also when it was created since the caller looked, and by its full JID
            const attrs = { id: `${jid}/home`, jid: `${jid}/home` };
            expect(await api.chatboxes.create(attrs.jid, attrs, _converse.exports.ChatBox)).toBe(chat);
            expect([chat.id, chat.get('jid')]).toEqual([jid, jid]);
        }),
    );

    it(
        'is given to those that ask for it in the order they asked',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const order = [];
            await Promise.all([1, 2, 3].map((n) => _converse.api.chats.get(jid, {}, true).then(() => order.push(n))));
            expect(order).toEqual([1, 2, 3]);
        }),
    );

    it(
        'can be created after a session ended while it was being created',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            const { api } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const contact = await api.contacts.get(jid);
            const get = vi.spyOn(api.contacts, 'get').mockResolvedValue(contact);
            get.mockReturnValueOnce(new Promise(() => {}));
            api.chats.get(jid, {}, true);
            await vi.waitFor(() => expect(get).toHaveBeenCalled());
            await api.trigger('clearSession', 'anonymous-reset', { synchronous: true });
            expect((await api.chats.get(jid, {}, true)).get('jid')).toBe(jid);
        }),
    );

    it(
        'keeps receiving messages after an own message stanza without a "to" attribute',
        // Regression test for https://github.com/conversejs/converse.js/issues/1237
        // An OMEMO sent-carbon from another own device arrives without a 'to'
        // attribute. This used to throw a fatal "jid is null" error inside the
        // message handler, removing it and breaking all subsequent message
        // reception. It must now be skipped gracefully.
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);

            const { handleMessageStanza } = _converse;

            // An own OMEMO message from another device, without a 'to' attribute.
            await handleMessageStanza(stx`
                <message type="chat" from="${_converse.bare_jid}/Conversations.6XS1" xmlns="jabber:client">
                    <encrypted xmlns="eu.siacs.conversations.axolotl">
                        <header sid="481260804">
                            <key rid="13480">MwohBS+dA9aZt81H1vOhR6cPQBLerWutQgFsambaeU/mmM8ZEAAYACIg</key>
                            <iv>2e5bKCRkds3hr6KasygF2A==</iv>
                        </header>
                    </encrypted>
                    <store xmlns="urn:xmpp:hints"/>
                </message>`);

            // Reception must still work after the malformed stanza above.
            await handleMessageStanza(
                mock.createChatMessage(_converse, contact_jid, 'This message must still arrive', 'chat'),
            );

            const chatbox = _converse.state.chatboxes.get(contact_jid);
            expect(chatbox.getMostRecentMessage().get('message')).toBe('This message must still arrive');
        }),
    );

    it(
        "considers both 'chat' and 'normal' messages as chat messages",
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);

            const { handleMessageStanza } = _converse;
            await handleMessageStanza(
                mock.createChatMessage(_converse, contact_jid, 'This is an info message', 'info'),
            );
            await handleMessageStanza(
                mock.createChatMessage(_converse, contact_jid, 'This is a normal message', 'normal'),
            );
            await handleMessageStanza(mock.createChatMessage(_converse, contact_jid, 'This is a chat message', 'chat'));

            const chatbox = _converse.state.chatboxes.get(contact_jid);
            const oldest_msg = chatbox.getOldestMessage();
            expect(oldest_msg.get('message')).toBe('This is a normal message');

            const newest_msg = chatbox.getMostRecentMessage();
            expect(newest_msg.get('message')).toBe('This is a chat message');
        }),
    );

    it(
        "doesn't send a 'received' marker when send_chat_markers excludes it",
        mock.initConverse(
            converse,
            ['rosterInitialized', 'chatBoxesInitialized'],
            { send_chat_markers: ['displayed', 'acknowledged'] },
            async (_converse) => {
                await mock.waitForRoster(_converse, 'current', 1);
                const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
                await mock.openChatBoxFor(_converse, contact_jid);

                const sent_markers = [];
                _converse.api.listen.on('sendMarker', (_chatbox, data) => {
                    sent_markers.push(data.type);
                    return data;
                });

                await _converse.handleMessageStanza(
                    mock.createChatMessage(_converse, contact_jid, 'A markable message', 'chat'),
                );
                const chatbox = _converse.state.chatboxes.get(contact_jid);
                expect(chatbox.getMostRecentMessage().get('message')).toBe('A markable message');

                // Let the sendMarker hook chain run before checking it.
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(sent_markers).not.toContain('received');
            },
        ),
    );
});
