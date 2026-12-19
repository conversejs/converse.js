import converse from '../../../dist/converse-headless.js';
import mock from '../../../tests/mock.js';

const { stx } = converse.env;

describe('A ChatBox', function () {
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
