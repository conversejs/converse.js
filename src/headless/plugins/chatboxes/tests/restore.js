import { describe, it, expect, vi } from 'vitest';
import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const room = (jid) => ({ type: 'chatroom', jid, id: jid, nick: 'romeo' });

describe('Restoring chats', function () {
    it(
        "doesn't create a stored chat that its type says not to",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, (_converse) => {
            const { chatboxes } = _converse.state;
            const { MUC } = _converse.exports;
            const kept = 'kept@montague.lit';
            const dropped = 'dropped@montague.lit';
            vi.spyOn(MUC, 'shouldCreate').mockImplementation((attrs) => attrs.jid !== dropped);
            const setup = vi.spyOn(MUC.prototype, 'setup');

            chatboxes.set([room(kept), room(dropped)], { add: true, parse: true });

            expect(chatboxes.get(kept)).toBeTruthy();
            expect(chatboxes.get(dropped)).toBeUndefined();
            expect(setup.mock.contexts.map((muc) => muc.get('jid'))).toEqual([kept]);
        }),
    );

    it(
        "doesn't create a stored room that isn't auto-joined, in singleton mode",
        mock.initConverse(converse, ['chatBoxesFetched'], { singleton: true }, (_converse) => {
            const { chatboxes } = _converse.state;
            const setup = vi.spyOn(_converse.exports.MUC.prototype, 'setup');

            chatboxes.set([room('lounge@montague.lit')], { add: true, parse: true });

            expect(chatboxes.get('lounge@montague.lit')).toBeUndefined();
            expect(setup).not.toHaveBeenCalled();
        }),
    );

    it(
        "doesn't create a stored chat of a type that isn't registered",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, (_converse) => {
            const { chatboxes } = _converse.state;
            const controlbox = { type: 'controlbox', id: 'controlbox' };

            chatboxes.set([controlbox, room('lounge@montague.lit')], { add: true, parse: true });

            expect(chatboxes.map((c) => c.get('type'))).toEqual(['chatroom']);
        }),
    );

    [
        { view_mode: 'embedded', hidden: false },
        { view_mode: 'overlayed', hidden: true },
    ].forEach(({ view_mode, hidden }) =>
        it(
            `opens a chat stored as closed and hidden in singleton mode, ${hidden ? 'minimized' : 'shown'} if ${view_mode}`,
            mock.initConverse(
                converse,
                ['chatBoxesFetched'],
                { singleton: true, view_mode, auto_join_rooms: ['lounge@montague.lit'], auto_join_on_invite: true },
                (_converse) => {
                    const { chatboxes } = _converse.state;
                    const jid = 'lounge@montague.lit';
                    const other = 'mercutio@montague.lit';
                    const stored = [{ type: 'chatbox', jid: other, id: other }, room(jid)].map((c) => ({
                        ...c,
                        closed: true,
                        hidden: true,
                    }));

                    chatboxes.set(stored, { add: true, merge: true, parse: true });

                    expect(chatboxes.get(jid).get('closed')).toBe(false);
                    expect(chatboxes.get(jid).get('hidden')).toBe(hidden);
                    expect(chatboxes.get(other).get('closed')).toBe(true);
                    expect(_converse.pluggable.initialized_plugins).not.toContain('converse-headlines');
                },
            ),
        ),
    );

    it(
        'joins a room without a stored nickname that the same tab had entered',
        mock.initConverse(
            converse,
            [],
            {
                auto_join_rooms: ['lounge@montague.lit'],
                auto_login: false,
                singleton: true,
                view_mode: 'embedded',
            },
            async (_converse) => {
                const { api, state } = _converse;
                const { u } = converse.env;
                const jid = 'lounge@montague.lit';
                const id = `muc.session-romeo@montague.lit-${jid}`;
                const session = { id, connection_status: converse.ROOMSTATUS.ENTERED };
                await _converse.storage.session.setItem(`${id}-${id}`, session);
                await _converse.storage.session.setItem(id, session);

                await api.user.login('romeo@montague.lit/orchard', 'secret');
                await mock.waitForMUCDiscoInfo(_converse, jid);
                await mock.waitForReservedNick(_converse, jid, '');
                const { sent_stanzas } = api.connection.get();
                await u.waitUntil(() =>
                    sent_stanzas.some((s) => s.nodeName === 'presence' && s.getAttribute('to') === `${jid}/Romeo`),
                );
                expect(state.chatboxes.get(jid).get('nick')).toBe('Romeo');
            },
        ),
    );

    it(
        "clears the messages of chats that aren't on the list on logout, but not another account's",
        mock.initConverse(
            converse,
            ['chatBoxesFetched'],
            { clear_cache_on_logout: true, persistent_store: 'sessionStorage' },
            async (_converse) => {
                const store = _converse.storage.session;
                const own = 'converse.messages-mercutio@montague.lit-romeo@montague.lit';
                const others = 'converse.messages-romeo@montague.lit-mercutio@montague.lit';
                for (const list of [own, others]) {
                    await store.setItem(list, [`${list}-1`]);
                    await store.setItem(`${list}-1`, { id: '1', body: 'Part, fools!' });
                }

                await _converse.api.user.logout();

                const keys = (await store.keys()).filter((k) => k.startsWith('converse.messages-'));
                expect(keys.sort()).toEqual([others, `${others}-1`]);
            },
        ),
    );
});
