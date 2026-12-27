import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { u } = converse.env;
const { DISCONNECTED } = converse.ROOMSTATUS;

/**
 * Loads a MUC as closed, as one from the cache that was resized and closed in
 * the overlayed view, and then enters another.
 * @param {any} _converse
 */
async function loadClosedAndEnterAnother(_converse) {
    const closed = _converse.state.chatboxes.create({
        id: 'closed@montague.lit',
        jid: 'closed@montague.lit',
        type: 'chatroom',
        closed: true,
    });
    await closed.initialized;
    return await mock.openAndEnterMUC(_converse, 'lounge@montague.lit', 'romeo');
}

describe('A MUC that was loaded as closed', function () {
    it(
        "doesn't get in the way of disconnecting",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const muc = await loadClosedAndEnterAnother(_converse);
            const events = [];
            api.listen.on('afterTearDown', () => events.push([muc.session.get('connection_status')]));
            api.listen.on('disconnected', () => events.push('disconnected'));

            await api.connection.get().finishDisconnection();
            await u.waitUntil(() => events.length === 2);
            expect(events).toEqual([[DISCONNECTED], 'disconnected']);
        }),
    );

    it(
        "isn't joined on reconnecting, or when checking whether we're still in it",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const muc = await loadClosedAndEnterAnother(_converse);
            const closed = await api.rooms.get('closed@montague.lit');
            const join = vi.spyOn(closed, 'join').mockResolvedValue(closed);
            const rejoin = vi.spyOn(muc, 'rejoin').mockResolvedValue(undefined);

            await closed.sendStatusPresence({ show: 'away' });
            await closed.rejoinIfNecessary();
            await closed.onReconnection();

            await api.connection.reconnect();
            await u.waitUntil(() => rejoin.mock.calls.length);
            expect(join).not.toHaveBeenCalled();
        }),
    );
});

describe('A MUC that was closed but kept', function () {
    it(
        "isn't joined on reconnecting, or when checking whether we're still in it",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, 'lounge@montague.lit', 'romeo');
            // As the dragresize plugin does for a resized MUC.
            vi.spyOn(muc, 'shouldDestroyOnClose').mockResolvedValue(false);
            vi.spyOn(muc, 'unregisterNickname').mockResolvedValue(undefined);
            await muc.close();
            expect(muc.get('closed')).toBe(true);

            const join = vi.spyOn(muc, 'join').mockResolvedValue(muc);
            await muc.rejoinIfNecessary();
            await muc.onReconnection();
            expect(join).not.toHaveBeenCalled();
        }),
    );
});
