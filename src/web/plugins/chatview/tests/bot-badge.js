import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

const node = 'https://conversejs.org/daemon';
const ver = 'WqGDXqJrmS8Zl0YG/Hec9mVgZAw=';

/** @param {any} _converse */
function cacheBotCaps(_converse) {
    _converse.state.caps_cache.store(
        { hash: 'sha-1', node, ver },
        {
            identities: [{ category: 'client', type: 'bot', name: 'conversed', lang: '' }],
            features: ['http://jabber.org/protocol/caps', 'http://jabber.org/protocol/disco#info'],
            dataforms: [],
        },
    );
}

describe('A message from a bot', function () {
    it(
        'shows a bot badge in a one-on-one chat, only for the resource that is a bot',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current');
            await api.waitUntil('capsInitialized');
            cacheBotCaps(_converse);

            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const send = (stanza) => api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            send(stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${jid}/agent">
                <c xmlns="http://jabber.org/protocol/caps" hash="sha-1" node="${node}" ver="${ver}"/>
            </presence>`);
            send(stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${jid}/phone"/>`);
            await u.waitUntil(() => _converse.state.presences.get(jid)?.resources.length === 2);

            await mock.openChatBoxFor(_converse, jid);
            for (const [resource, body] of [
                ['agent', 'Beep'],
                ['phone', 'Hello'],
            ]) {
                send(stx`<message xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${jid}/${resource}" type="chat" id="${u.getUniqueId()}">
                    <body>${body}</body>
                </message>`);
            }
            const view = _converse.chatboxviews.get(jid);
            await u.waitUntil(() => view.querySelectorAll('.chat-msg').length === 2);
            const [bot_msg, human_msg] = view.querySelectorAll('.chat-msg');
            await u.waitUntil(() => bot_msg.querySelector('.chat-msg__bot-badge'));
            expect(human_msg.querySelector('.chat-msg__author')).not.toBe(null);
            expect(human_msg.querySelector('.chat-msg__bot-badge')).toBe(null);

            // The badge stays once the bot has gone offline.
            send(
                stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${jid}/agent" type="unavailable"/>`,
            );
            await u.waitUntil(() => !_converse.state.presences.get(jid).resources.get('agent'));
            await view.querySelector('converse-chat-message')?.updateComplete;
            expect(bot_msg.querySelector('.chat-msg__bot-badge')).not.toBe(null);
        }),
    );
});
