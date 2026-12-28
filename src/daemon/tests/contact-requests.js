import { afterEach, describe, expect, it } from 'vitest';
import { _converse, converse } from '@converse/headless';
import { BENVOLIO } from './account.js';
import { JID, startDaemon } from './harness.js';

const { stx, u } = converse.env;

const JULIET = 'juliet@capulet.lit';
const MERCUTIO = 'mercutio@montague.lit';
const STRANGER = 'stranger@example.org';

describe('Requests to see our presence', () => {
    let daemon, client, requests;

    /** @param {Parameters<typeof startDaemon>[0]} options */
    async function begin(options) {
        daemon = await startDaemon(options);
        requests = [];
        client = await daemon.connect();
        client.onEvent((event) => requests.push(event.request.from));
        await client.request('events.subscribe', { type: 'request' });
    }

    afterEach(async () => {
        client?.close();
        await daemon?.stop();
    });

    /** @param {string} from */
    const ask = (from) =>
        daemon.receive(stx`<presence xmlns="jabber:client" from="${from}" to="${JID}" type="subscribe"/>`);

    /** The answer the daemon sends to a JID. */
    const answerTo = async (jid) => {
        const answer = await u.waitUntil(() =>
            daemon.connection.sent_stanzas.find(
                (s) => s.getAttribute('to') === jid && ['subscribed', 'unsubscribed'].includes(s.getAttribute('type')),
            ),
        );
        return answer.getAttribute('type');
    };

    /** The JIDs of those whose request is listed as unanswered. */
    const listed = async () => {
        const { contacts } = await client.request('contacts.list', {});
        return contacts.filter(({ requesting }) => requesting).map(({ jid }) => jid);
    };

    it('are declined in bot mode when a stranger asks, without a trace', async () => {
        await begin({ mode: 'bot' });
        ask(STRANGER);
        expect(await answerTo(STRANGER)).toBe('unsubscribed');
        const { contacts } = await client.request('contacts.list', { query: STRANGER });
        expect(contacts).toEqual([]);
        expect(requests).toEqual([]);
    });

    it('are not declined in bot mode from the owner, or a contact with a subscription', async () => {
        await begin({ mode: 'bot', roster: [{ jid: JULIET, subscription: 'to' }] });
        await client.request('contacts.add', { jid: MERCUTIO });
        [JULIET, MERCUTIO, BENVOLIO].forEach(ask);
        expect(await answerTo(JULIET)).toBe('subscribed');
        expect(await answerTo(MERCUTIO)).toBe('subscribed');
        await u.waitUntil(() => requests.length);
        expect(requests).toEqual([BENVOLIO]);
        expect(await listed()).toEqual([BENVOLIO]);
    });

    it("are accepted in bot mode when the account's own settings accept everyone", async () => {
        await begin({ mode: 'bot', settings: { auto_subscribe: true } });
        ask(STRANGER);
        expect(await answerTo(STRANGER)).toBe('subscribed');
    });

    it("are not declined in bot mode from those the account's own settings list", async () => {
        await begin({ mode: 'bot', settings: { allow_contact_requests: [JULIET] } });
        ask(JULIET);
        await u.waitUntil(() => requests.length);
        expect(requests).toEqual([JULIET]);
    });

    it('that were stored before are declined in bot mode when the server sends them again', async () => {
        await begin({ mode: 'bot' });
        // As an earlier version left it in the cache, which test runs clear on every stop.
        _converse.state.roster.create({ jid: STRANGER, requesting: true });
        expect(await listed()).toContain(STRANGER);

        ask(STRANGER);
        expect(await answerTo(STRANGER)).toBe('unsubscribed');
        expect(await listed()).not.toContain(STRANGER);
        expect(requests).toEqual([]);
    });

    it.each([
        ['owner_only', BENVOLIO],
        ['as_user', 'romeo@montague.lit'],
    ])('wait for an answer in %s mode', async (mode, owner) => {
        await begin({ mode, owner });
        const from = `${mode}@example.org`;
        ask(from);
        await u.waitUntil(() => requests.length);
        expect(requests).toEqual([from]);
        expect(await listed()).toContain(from);
    });
});
