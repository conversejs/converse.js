import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, sizzle, stx, u } = converse.env;

const STRANGER = 'stranger@example.org';
const FRIEND = 'friend@example.org';

/** Feeds a suggestion into the connection, as if the server had sent it. */
function suggest(_converse, items, { from = STRANGER, type = 'normal' } = {}) {
    _converse.api.connection.get()._dataRecv(
        mock.createRequest(
            _converse,
            stx`<message xmlns="jabber:client" from="${from}/phone" type="${type}">
                    <x xmlns="${Strophe.NS.ROSTERX}">${items}</x>
                </message>`,
        ),
    );
}

const item = (jid) => stx`<item xmlns="${Strophe.NS.ROSTERX}" action="add" jid="${jid}"/>`;

/** The roster sets sent, and then the subscription requests. */
function sentAdditions(_converse) {
    const { IQ_stanzas, sent_stanzas } = _converse.api.connection.get();
    return [
        ...IQ_stanzas.filter((s) => sizzle(`iq[type="set"] > query[xmlns="${Strophe.NS.ROSTER}"]`, s).length),
        ...sent_stanzas.filter((s) => s.matches('presence[type="subscribe"]')),
    ];
}

/** Lets the hook's listeners, and what follows them, run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('Suggested contacts (XEP-0144)', function () {
    it(
        'are not added when nothing asks the user',
        mock.initConverse(converse, [], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 0);
            suggest(_converse, item(STRANGER));
            await settle();
            expect(sentAdditions(_converse)).toEqual([]);
            expect(await _converse.api.contacts.get(STRANGER)).toBeUndefined();
        }),
    );

    it(
        'are put to the user, except for those that are invalid, ourselves or on the roster',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            const known = _converse.state.roster.at(0).get('jid');
            const listener = vi.fn(() => []);
            api.listen.on('confirmRosterSuggestion', listener);

            suggest(
                _converse,
                stx`<item xmlns="${Strophe.NS.ROSTERX}" jid="Friend@example.org/phone" name="F"><group>Pals</group></item>
                    <item xmlns="${Strophe.NS.ROSTERX}" action="delete" jid="deleted@example.org"/>
                    <item xmlns="${Strophe.NS.ROSTERX}" action="modify" jid="modified@example.org"/>
                    ${[FRIEND, 'nope', 'a b@example.org', 'foo/x@y', '/x@y', known, _converse.bare_jid].map(item)}
                    <item xmlns="${Strophe.NS.ROSTERX}" action="add"/>`,
            );
            await u.waitUntil(() => listener.mock.calls.length);
            expect(listener.mock.calls[0][0]).toEqual({
                from: STRANGER,
                contacts: [{ jid: FRIEND, name: 'F', groups: ['Pals'] }],
            });

            // Nothing is left to ask about.
            suggest(_converse, [known, 'nope'].map(item), { from: FRIEND });
            suggest(_converse, item('a@example.org'), { from: 'room@example.org', type: 'groupchat' });
            await settle();
            expect(listener).toHaveBeenCalledOnce();
            expect(sentAdditions(_converse)).toEqual([]);
        }),
    );

    it(
        'are added and subscribed to only if approved, also when the server refuses one',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            api.listen.on('confirmRosterSuggestion', () => ['refused@example.org', FRIEND]);
            suggest(_converse, ['refused@example.org', 'unwanted@example.org', FRIEND].map(item));

            const rosterSet = (jid) =>
                u.waitUntil(() => sentAdditions(_converse).find((s) => s.querySelector(`item[jid="${jid}"]`)));
            const answer = async (jid, type, child = '') => {
                const id = (await rosterSet(jid)).getAttribute('id');
                const iq = stx`<iq xmlns="jabber:client" type="${type}" id="${id}">${child}</iq>`;
                api.connection.get()._dataRecv(mock.createRequest(_converse, iq));
            };
            await answer(
                'refused@example.org',
                'error',
                stx`<error xmlns="jabber:client" type="cancel"><not-allowed xmlns="${Strophe.NS.STANZAS}"/></error>`,
            );
            await answer(FRIEND, 'result');

            await u.waitUntil(() => sentAdditions(_converse).length === 3);
            expect(sentAdditions(_converse)[2].getAttribute('to')).toBe(FRIEND);
            expect(await api.contacts.get('unwanted@example.org')).toBeUndefined();
        }),
    );

    it(
        'are asked about one sender at a time, together if they still wait, and no more from who was declined',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            const answers = [];
            const listener = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
            api.listen.on('confirmRosterSuggestion', listener);
            /** Who was asked about, and for which contacts. */
            const asked = (n) =>
                u
                    .waitUntil(() => listener.mock.calls[n]?.[0])
                    .then(({ from, contacts }) => [from, ...contacts.map(({ jid }) => jid)]);

            suggest(_converse, item('one@example.org'));
            expect(await asked(0)).toEqual([STRANGER, 'one@example.org']);
            suggest(_converse, item('two@example.org'));
            suggest(_converse, item('three@example.org'), { from: FRIEND });
            suggest(_converse, item('four@example.org'));
            await settle();
            expect(listener).toHaveBeenCalledOnce();

            answers[0](['one@example.org']);
            const { IQ_stanzas } = api.connection.get();
            const iq = await u.waitUntil(() => IQ_stanzas.find((s) => sizzle('item[jid="one@example.org"]', s).length));
            api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq xmlns="jabber:client" type="result" id="${iq.getAttribute('id')}"/>`,
                    ),
                );
            expect(await asked(1)).toEqual([STRANGER, 'two@example.org', 'four@example.org']);

            answers[1]([]);
            expect(await asked(2)).toEqual([FRIEND, 'three@example.org']);
            answers[2]([]);
            suggest(_converse, item('five@example.org'));
            await settle();
            expect(listener).toHaveBeenCalledTimes(3);
        }),
    );

    it(
        'are neither added nor asked about once the session they arrived in has ended',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            const { roster } = _converse.state;
            let answer;
            const listener = vi.fn(() => new Promise((resolve) => (answer = resolve)));
            api.listen.on('confirmRosterSuggestion', listener);
            const addContact = vi.spyOn(roster, 'addContact');

            suggest(_converse, item(FRIEND));
            suggest(_converse, item(FRIEND), { from: 'other@example.org' });
            await u.waitUntil(() => answer);
            await api.user.logout();
            await api.user.login('romeo@montague.lit/orchard', 'secret');
            await mock.waitForRoster(_converse, 'current', 0);
            answer([FRIEND]);
            await settle();
            expect(addContact).not.toHaveBeenCalled();
            expect(listener).toHaveBeenCalledOnce();
        }),
    );

    it(
        'are ignored from the occupants of a groupchat, whose address is not their own',
        mock.initConverse(converse, [], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 0);
            const listener = vi.fn(() => []);
            _converse.api.listen.on('confirmRosterSuggestion', listener);
            const room = 'room@conference.example.org';
            _converse.state.chatboxes.add({ jid: room, id: room, type: 'chatroom' });
            suggest(_converse, item(STRANGER), { from: room, type: 'chat' });
            await settle();
            expect(listener).not.toHaveBeenCalled();
        }),
    );

    it(
        'are ignored from someone not on the roster if allow_non_roster_messaging is false',
        mock.initConverse(converse, [], { allow_non_roster_messaging: false }, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            const known = _converse.state.roster.at(0).get('jid');
            const listener = vi.fn(() => []);
            _converse.api.listen.on('confirmRosterSuggestion', listener);
            suggest(_converse, item(STRANGER));
            suggest(_converse, item(FRIEND), { from: known });
            await settle();
            expect(listener.mock.calls.map(([{ from }]) => from)).toEqual([known]);
        }),
    );
});
