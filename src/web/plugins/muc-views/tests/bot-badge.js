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
        'shows a bot badge in a groupchat',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            const muc_jid = 'lounge@montague.lit';
            const model = await mock.openAndEnterMUC(_converse, muc_jid, 'romeo');
            await api.waitUntil('capsInitialized');
            cacheBotCaps(_converse);

            const send = (stanza) => api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));
            send(stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${muc_jid}/agent">
                <c xmlns="http://jabber.org/protocol/caps" hash="sha-1" node="${node}" ver="${ver}"/>
                <x xmlns="http://jabber.org/protocol/muc#user"><item affiliation="none" role="participant"/></x>
            </presence>`);
            send(stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${muc_jid}/juliet">
                <x xmlns="http://jabber.org/protocol/muc#user"><item affiliation="none" role="participant"/></x>
            </presence>`);
            await u.waitUntil(() => model.occupants.findWhere({ nick: 'agent' })?.get('is_bot'));

            for (const [nick, body] of [
                ['agent', 'Beep'],
                ['juliet', 'Hello'],
            ]) {
                send(stx`<message xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${muc_jid}/${nick}" type="groupchat" id="${u.getUniqueId()}">
                    <body>${body}</body>
                </message>`);
            }
            const view = _converse.chatboxviews.get(muc_jid);
            await u.waitUntil(() => view.querySelectorAll('.chat-msg').length === 2);
            const [bot_msg, human_msg] = view.querySelectorAll('.chat-msg');
            await u.waitUntil(() => bot_msg.querySelector('.chat-msg__bot-badge'));
            expect(human_msg.querySelector('.chat-msg__author')).not.toBe(null);
            expect(human_msg.querySelector('.chat-msg__bot-badge')).toBe(null);

            // The badge stays once the bot has left.
            send(stx`<presence xmlns="jabber:client" to="romeo@montague.lit/orchard" from="${muc_jid}/agent" type="unavailable">
                <x xmlns="http://jabber.org/protocol/muc#user"><item affiliation="none" role="none"/></x>
            </presence>`);
            await u.waitUntil(() => !model.occupants.findWhere({ nick: 'agent' }));
            await view.querySelector('converse-chat-message')?.updateComplete;
            expect(bot_msg.querySelector('.chat-msg__bot-badge')).not.toBe(null);
        }),
    );
});
