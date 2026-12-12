import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, stx, u } = converse.env;

const STRANGER = 'stranger@montague.lit';

describe('A contact we only chatted with', function () {
    it(
        'who asks to see our presence is asked about, not accepted',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            const contact = await api.contacts.add({ jid: STRANGER }, false, false);
            expect(contact.isUnsaved()).toBe(true);

            const requests = [];
            api.listen.on('contactRequest', (c) => requests.push(c));
            api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<presence xmlns="jabber:client" from="${STRANGER}/phone" type="subscribe"><status>Hi</status></presence>`,
                    ),
                );
            await u.waitUntil(() => contact.get('requesting'));

            expect(contact.get('request_message')).toBe('Hi');
            expect(requests).toEqual([contact]);
            const { sent_stanzas } = api.connection.get();
            expect(sent_stanzas.some((s) => s.matches(`presence[type="subscribed"][to="${STRANGER}"]`))).toBe(false);
        }),
    );

    it(
        'is forgotten when removed, without asking the server',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            const contact = await api.contacts.add({ jid: STRANGER }, false, false);
            const { IQ_stanzas } = api.connection.get();
            const before = IQ_stanzas.length;

            await contact.remove(true);

            expect(await api.contacts.get(STRANGER)).toBeUndefined();
            const roster_sets = IQ_stanzas.slice(before).filter((s) =>
                s.querySelector(`query[xmlns="${Strophe.NS.ROSTER}"]`),
            );
            expect(roster_sets).toEqual([]);
        }),
    );
});
