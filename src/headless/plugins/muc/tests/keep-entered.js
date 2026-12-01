import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { stx, u } = converse.env;
const muc_jid = 'lounge@montague.lit';
const nick = 'romeo';

/**
 * Waits for the XEP-0410 self-ping, and answers it.
 * @param {any} _converse
 * @param {string|null} condition - The error condition to answer with, or null for a result
 */
async function answerSelfPing(_converse, condition) {
    const { IQ_stanzas } = _converse.api.connection.get();
    const ping = await u.waitUntil(() =>
        IQ_stanzas.find((iq) => iq.getAttribute('to') === `${muc_jid}/${nick}` && iq.querySelector('ping')),
    );
    IQ_stanzas.splice(IQ_stanzas.indexOf(ping), 1);
    const id = ping.getAttribute('id');
    const answer = condition
        ? stx`<iq type="error" id="${id}" from="${muc_jid}/${nick}" to="${_converse.jid}" xmlns="jabber:client">
                <error type="cancel"><${condition} xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error>
            </iq>`
        : stx`<iq type="result" id="${id}" from="${muc_jid}/${nick}" to="${_converse.jid}" xmlns="jabber:client"/>`;
    _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, answer));
}

describe('A MUC that may have dropped us', function () {
    it(
        'is joined again after removing us because of a technical problem',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence from="${muc_jid}/${nick}" to="${_converse.jid}" type="unavailable" xmlns="jabber:client">
                        <x xmlns="http://jabber.org/protocol/muc#user">
                            <item affiliation="none" role="none"/>
                            <status code="110"/>
                            <status code="333"/>
                        </x>
                    </presence>`,
                ),
            );
            await u.waitUntil(() => rejoin.mock.calls.length);
            // It has said we're out, so there's no need to ask.
            const { IQ_stanzas } = _converse.api.connection.get();
            expect(IQ_stanzas.some((iq) => iq.querySelector('ping'))).toBe(false);
        }),
    );

    it(
        'is joined again after removing us without saying why',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            // As when a session with our JID, that the server held on to, ends after we've rejoined.
            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence from="${muc_jid}/${nick}" to="${_converse.jid}" type="unavailable" xmlns="jabber:client">
                        <x xmlns="http://jabber.org/protocol/muc#user">
                            <item affiliation="none" role="none"/>
                            <status code="110"/>
                        </x>
                    </presence>`,
                ),
            );
            await answerSelfPing(_converse, 'not-acceptable');
            await u.waitUntil(() => rejoin.mock.calls.length);
        }),
    );

    it(
        'is not joined again after it has been destroyed',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence from="${muc_jid}/${nick}" to="${_converse.jid}" type="unavailable" xmlns="jabber:client">
                        <x xmlns="http://jabber.org/protocol/muc#user">
                            <item affiliation="none" role="none"/>
                            <status code="110"/>
                            <destroy jid="parlour@montague.lit"><reason>Moved</reason></destroy>
                        </x>
                    </presence>`,
                ),
            );
            await u.waitUntil(() => muc.session.get('connection_status') === converse.ROOMSTATUS.DESTROYED);
            expect(muc.get('moved_jid')).toBe('parlour@montague.lit');
            expect(muc.get('destroyed_reason')).toBe('Moved');
            expect(rejoin).not.toHaveBeenCalled();
            const { IQ_stanzas } = _converse.api.connection.get();
            expect(IQ_stanzas.some((iq) => iq.querySelector('ping'))).toBe(false);
        }),
    );

    it(
        'is joined again if it answers a presence update by saying we are not in it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            // As Prosody answers a presence from someone who isn't an occupant.
            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence from="${muc_jid}" to="${_converse.jid}" type="error" xmlns="jabber:client">
                        <error type="cancel">
                            <item-not-found xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/>
                            <text xmlns="urn:ietf:params:xml:ns:xmpp-stanzas">You are not currently connected to this chat</text>
                        </error>
                    </presence>`,
                ),
            );
            await answerSelfPing(_converse, 'not-acceptable');
            await u.waitUntil(() => rejoin.mock.calls.length);
            expect(muc.session.get('disconnection_message')).toBeUndefined();
        }),
    );

    it(
        'is not joined again if it refuses a new nickname',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<presence from="${muc_jid}/juliet" to="${_converse.jid}" type="error" xmlns="jabber:client">
                        <error type="cancel">
                            <not-acceptable xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/>
                        </error>
                    </presence>`,
                ),
            );
            // The user is told why.
            await u.waitUntil(() => muc.session.get('disconnection_message'));
            expect(rejoin).not.toHaveBeenCalled();
        }),
    );

    it(
        'is joined again if a self-ping after a silence says we are not in it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            // Not heard from for long enough yet.
            await muc.keepEntered(60000);
            expect(_converse.api.connection.get().IQ_stanzas.some((iq) => iq.querySelector('ping'))).toBe(false);

            // Passed on to a client of ours that doesn't answer pings: we're still in.
            let checked = muc.keepEntered(0);
            await answerSelfPing(_converse, 'service-unavailable');
            await checked;
            expect(rejoin).not.toHaveBeenCalled();

            checked = muc.keepEntered(0);
            await answerSelfPing(_converse, 'not-acceptable');
            await checked;
            expect(rejoin).toHaveBeenCalledOnce();
        }),
    );

    it(
        'is left as it is if a self-ping can not reach it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            const checked = muc.keepEntered(0);
            await answerSelfPing(_converse, 'remote-server-timeout');
            await checked;
            expect(rejoin).not.toHaveBeenCalled();
            expect(muc.isEntered()).toBe(true);
        }),
    );

    it(
        'is joined again if a self-ping says it no longer exists',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);
            const { IQ_stanzas } = _converse.api.connection.get();
            const disco_queries = () =>
                IQ_stanzas.filter(
                    (iq) =>
                        iq.getAttribute('to') === muc_jid &&
                        iq.firstElementChild?.getAttribute('xmlns') === 'http://jabber.org/protocol/disco#info',
                );
            const queried = disco_queries().length;

            const checked = muc.keepEntered(0);
            await answerSelfPing(_converse, 'item-not-found');
            // Not a nickname change: the MUC itself is gone, as after a server restart.
            const query = await u.waitUntil(() => disco_queries().length > queried && disco_queries().pop());
            _converse.api.connection.get()._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq type="error" id="${query.getAttribute('id')}" from="${muc_jid}" to="${_converse.jid}" xmlns="jabber:client">
                        <error type="cancel"><item-not-found xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error>
                    </iq>`,
                ),
            );
            await checked;
            expect(rejoin).toHaveBeenCalledOnce();
        }),
    );

    it(
        'is not joined again if we leave it while pinging it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            const checked = muc.keepEntered(0);
            muc.session.save('connection_status', converse.ROOMSTATUS.CLOSING);
            await answerSelfPing(_converse, 'not-acceptable');
            await checked;
            expect(rejoin).not.toHaveBeenCalled();
        }),
    );

    it(
        'is not joined again while the join is still looking it up',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            // Silent for two minutes, and then joined again.
            const now = Date.now();
            vi.spyOn(Date, 'now').mockReturnValue(now + 120000);
            // Not awaited: it waits for the disco#info query, which is left unanswered.
            muc.rejoin();
            await u.waitUntil(() => muc.session.get('connection_status') === converse.ROOMSTATUS.CONNECTING);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            await muc.keepEntered(60000);
            expect(rejoin).not.toHaveBeenCalled();
        }),
    );

    it(
        'is checked on once muc_ping_interval is set',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.openAndEnterMUC(_converse, muc_jid, nick);
            // Silent for two minutes.
            vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120000);
            _converse.api.settings.set('muc_ping_interval', 1);
            await answerSelfPing(_converse, null);
            _converse.api.settings.set('muc_ping_interval', 0);
        }),
    );

    it(
        'is joined again if it leaves a join unanswered',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, muc_jid, nick);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);
            muc.session.save('connection_status', converse.ROOMSTATUS.CONNECTING);

            await muc.keepEntered(0);
            expect(rejoin).toHaveBeenCalledOnce();
        }),
    );
});
