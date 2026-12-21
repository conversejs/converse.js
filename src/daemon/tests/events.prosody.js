/**
 * Event subscriptions between daemons on a real Prosody: a message that
 * another account's daemon sends has to reach a subscriber here, through the
 * server, as it would for a `wait`.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { run } from '../../cli/tests/run.js';
import { EXIT } from '../../cli/exit-codes.js';
import { eventually, registerAccount, startDaemon, startProxy } from './real-server.js';
import { MUC_DOMAIN } from '../../../tests/prosody/server.js';

describe('Event subscriptions on a real Prosody', () => {
    const daemons = [];
    let romeo, juliet;

    beforeAll(async () => {
        [romeo, juliet] = await Promise.all([
            registerAccount('romeo').then(startDaemon),
            registerAccount('juliet').then(startDaemon),
        ]);
        daemons.push(romeo, juliet);
    });

    afterAll(() => Promise.all(daemons.map((d) => d.stop())));

    it('delivers a message from another daemon to a subscriber waiting for it', async () => {
        const body = `Wherefore art thou ${Date.now()}?`;
        const delivered = Promise.withResolvers();
        juliet.onEvent((event) => {
            if (event.message.body === body) delivered.resolve(event);
        });
        // The subscription is in place before the send, so the server's reply
        // can't beat it.
        const { subscription } = await juliet.request('events.subscribe', { from: romeo.jid, once: true });

        await romeo.request('messages.send', { to: juliet.jid, body });
        const event = await delivered.promise;

        expect(event).toEqual({
            subscription,
            type: 'message',
            message: {
                id: expect.any(String),
                conversation: romeo.jid,
                from: romeo.jid,
                nick: null,
                direction: 'incoming',
                time: expect.any(String),
                body,
                encryption: null,
                reply_to: null,
                edited: null,
                retracted: null,
                reactions: {},
                status: 'received',
                error_code: null,
                delivered: null,
            },
        });
    });

    it('makes `wait` on one daemon return the message another daemon sends', async () => {
        const waiting = run(juliet.env, 'wait', '--from', romeo.jid, '--timeout', '30', '--json');
        const exited = waiting.then(() => true);
        const pause = () => new Promise((resolve) => setTimeout(resolve, 300));

        // `wait` only sees messages that arrive after it subscribes, and it
        // takes a moment to connect, so keep sending until it has exited.
        for (let n = 0; !(await Promise.race([exited, pause()])); n++) {
            await romeo.request('messages.send', { to: juliet.jid, body: `Ping ${n}` });
        }

        const { code, stdout, stderr } = await waiting;
        expect(stderr).toBe('');
        expect(code).toBe(EXIT.OK);
        expect(JSON.parse(stdout)).toMatchObject({
            conversation: romeo.jid,
            from: romeo.jid,
            direction: 'incoming',
            body: expect.stringMatching(/^Ping \d+$/),
        });
    });
});

describe('Events other than messages, on a real Prosody', () => {
    let proxy, romeo, juliet;
    const events = [];

    beforeAll(async () => {
        proxy = await startProxy();
        [romeo, juliet] = await Promise.all([
            registerAccount('romeo').then(startDaemon),
            // Without Stream Management, a cut connection starts a new session, to which the server reports all presence.
            registerAccount('juliet').then((account) =>
                startDaemon(account, { websocket_url: proxy.websocket_url, settings: { enable_smacks: false } }),
            ),
        ]);
        juliet.onEvent(({ subscription: _subscription, ...event }) => events.push(event));
        for (const type of ['presence', 'request', 'invitation']) {
            await juliet.request('events.subscribe', { type, from: romeo.jid });
        }
    });

    afterAll(async () => {
        await Promise.all([romeo?.stop(), juliet?.stop()]);
        await proxy?.close();
    });

    const presenceOfRomeo = async () => {
        const { contacts } = await juliet.request('contacts.list', { query: romeo.jid });
        return contacts[0]?.presence;
    };

    it('delivers a subscription request', async () => {
        await romeo.requestFull('contacts.add', { jid: juliet.jid, approve: true });
        await eventually(async () => events.length, { what: 'the request' });
        expect(events).toEqual([{ type: 'request', request: expect.objectContaining({ from: romeo.jid }) }]);
    });

    it("delivers a contact's changes of presence, but not what it still is after reconnecting", async () => {
        await juliet.requestFull('contacts.add', { jid: romeo.jid, approve: true });
        await eventually(async () => (await presenceOfRomeo()) === 'online', { what: 'Romeo to be online' });

        events.length = 0;
        proxy.drop();
        await eventually(async () => proxy.sent().length > 1, { timeout: 30000, what: 'a new connection' });
        // The server delivers this once we're available again, after it has told us who's online.
        await romeo.request('messages.send', { to: juliet.jid, body: 'Still here' });
        await eventually(
            async () => {
                const { messages } = await juliet.request('messages.list', { conversation: romeo.jid });
                return messages.some((m) => m.body === 'Still here');
            },
            { timeout: 30000, what: 'the message' },
        );
        await eventually(async () => (await presenceOfRomeo()) === 'online', { what: 'Romeo to be online again' });
        await romeo.requestFull('presence.set', { show: 'xa' });
        await eventually(async () => events.length, { what: 'the change' });
        expect(events).toEqual([
            { type: 'presence', presence: { from: romeo.jid, presence: 'xa', previous: 'online' } },
        ]);
    });

    it('delivers a direct invitation', async () => {
        events.length = 0;
        const room = `events-${Date.now()}@${MUC_DOMAIN}`;
        await romeo.requestFull('rooms.create', { room });
        await romeo.requestFull('rooms.invite', { room, jid: juliet.jid });
        await eventually(async () => events.length, { what: 'the invitation' });
        expect(events).toEqual([
            {
                type: 'invitation',
                invitation: expect.objectContaining({ room, from: romeo.jid, mediated: false }),
            },
        ]);
    });
});
