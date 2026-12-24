/**
 * What subscribers are sent when the connection drops and comes back: each
 * message once, whatever the server sends again to catch us up.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { converse } from '@converse/headless';
import { JID, startDaemon } from './harness.js';

const { Strophe, stx, u } = converse.env;

const GARDEN = 'garden@conference.montague.lit';
const JULIET = 'juliet@capulet.lit';

describe.each([
    { kind: 'a room', conversation: GARDEN, from: `${GARDEN}/juliet`, type: 'groupchat' },
    { kind: 'a one-to-one chat', conversation: JULIET, from: `${JULIET}/balcony`, type: 'chat' },
])('After a reconnect, in $kind', ({ conversation, from, type }) => {
    let daemon, client;
    /** The server's archive of the conversation, which specs add to. */
    const archive = [];
    /** The bodies of the messages sent to an events.subscribe and an inbox.subscribe subscriber. */
    let watched, inbox;

    beforeAll(async () => {
        daemon = await startDaemon({
            roster: [{ jid: JULIET, name: 'Juliet' }],
            rooms: [{ jid: GARDEN, nick: 'agent' }],
            archive: type === 'chat' ? archive : [],
            room_archives: type === 'groupchat' ? { [GARDEN]: archive } : {},
        });
        await daemon.enterRoom(GARDEN);
        client = await daemon.connect();
        const events = await client.request('events.subscribe');
        const unread = await client.request('inbox.subscribe');
        client.onEvent(({ subscription, message }) => {
            if (subscription === events.subscription) watched.push(message.body);
            if (subscription === unread.subscription) inbox.push(message.body);
        });
    });

    afterAll(async () => {
        client?.close();
        await daemon?.stop();
    });

    beforeEach(() => {
        archive.length = 0;
        watched = [];
        inbox = [];
    });

    afterEach(() => vi.restoreAllMocks());

    /** Delivers a message as it's sent, or, with `stamp`, late. */
    function receive({ msgid, body, replace_id, stamp, stanza_id }) {
        const by = type === 'groupchat' ? GARDEN : Strophe.getBareJidFromJid(JID);
        daemon.receive(stx`
            <message xmlns="jabber:client" from="${from}" to="${JID}" type="${type}" id="${msgid}">
                <body>${body}</body>
                ${replace_id ? stx`<replace xmlns="${Strophe.NS.MESSAGE_CORRECT}" id="${replace_id}"/>` : ''}
                ${stanza_id ? stx`<stanza-id xmlns="${Strophe.NS.SID}" id="${stanza_id}" by="${by}"/>` : ''}
                ${stamp ? stx`<delay xmlns="urn:xmpp:delay" stamp="${stamp}"/>` : ''}
            </message>`);
    }

    /** Waits until everything received so far has been handled, by sending one more message. */
    async function settle() {
        const body = `Settled ${u.getUniqueId()}`;
        receive({ msgid: u.getUniqueId(), body });
        await vi.waitFor(() => expect(inbox).toContain(body));
        const sent = (bodies) => bodies.filter((b) => !b.startsWith('Settled'));
        return { watched: sent(watched), inbox: sent(inbox) };
    }

    /**
     * Drops the connection and restores it, and waits for the archive's answer.
     * @param {boolean} resumed - Whether the server still had the stream, or this is a new session
     * @param {() => void} [onReconnected] - Called before the archive has answered
     */
    async function reconnect(resumed, onReconnected = () => {}) {
        const { api, connection } = daemon;
        vi.spyOn(connection, 'hasResumed').mockReturnValue(resumed);
        connection.sent_stanzas.length = 0;
        const answered = new Promise((resolve) => {
            const listener = ({ chatbox }) => {
                if (chatbox.get('jid') !== conversation) return;

                api.listen.not('MAMResult', listener);
                resolve(chatbox);
            };
            api.listen.on('MAMResult', listener);
        });
        const reconnected = new Promise((resolve) => {
            const listener = (chat) => {
                if (chat.get('jid') !== conversation) return;

                api.listen.not('chatReconnected', listener);
                onReconnected();
                resolve();
            };
            api.listen.on('chatReconnected', listener);
        });
        await api.connection.reconnect();
        await reconnected;
        if (!resumed) await daemon.enterRoom(GARDEN);
        // The answer's messages are queued right after this event.
        const chatbox = await answered;
        await new Promise((resolve) => setTimeout(resolve));
        await chatbox.msg_chain;
    }

    const now = () => new Date().toISOString();

    describe.each([
        { how: 'that resumes the stream', resumed: true },
        { how: 'that starts a new session', resumed: false },
    ])('$how', ({ resumed }) => {
        it('sends no message again that the archive returns, corrected or not', async () => {
            const [plain, typo, fixed] = [u.getUniqueId(), u.getUniqueId(), u.getUniqueId()];
            receive({ msgid: plain, body: 'Good night' });
            await settle();
            receive({ msgid: typo, body: 'Partnig' });
            await settle();
            receive({ msgid: fixed, body: 'Parting', replace_id: typo });
            const before = await settle();
            expect(before.watched).toEqual(['Good night', 'Partnig', 'Parting']);

            // The server's clock is ahead of ours, so its archive has these after what we ask for from.
            archive.push(
                { id: `a-${plain}`, msgid: plain, from, body: 'Good night', time: now() },
                { id: `a-${typo}`, msgid: typo, from, body: 'Partnig', time: now() },
                { id: `a-${fixed}`, msgid: fixed, from, body: 'Parting', time: now(), replace_id: typo },
            );
            await reconnect(resumed);
            expect(await settle()).toEqual(before);
        });

        it('sends no message again that the server delivers late, corrected or not', async () => {
            const [plain, typo, fixed] = [u.getUniqueId(), u.getUniqueId(), u.getUniqueId()];
            const messages = [
                { msgid: plain, body: 'Good night' },
                { msgid: typo, body: 'Partnig' },
                { msgid: fixed, body: 'Parting', replace_id: typo },
            ];
            for (const message of messages) {
                receive(message);
                await settle();
            }
            const before = await settle();
            const stamp = now();
            await reconnect(resumed, () => messages.forEach((m) => receive({ ...m, stamp })));
            expect(await settle()).toEqual(before);
        });

        it('keeps to the last correction when they are delivered again without the original', async () => {
            const [typo, first, second] = [u.getUniqueId(), u.getUniqueId(), u.getUniqueId()];
            const corrections = [
                { msgid: first, body: 'Partin', replace_id: typo },
                { msgid: second, body: 'Parting', replace_id: typo },
            ];
            for (const correction of corrections) {
                receive(correction);
                await settle();
            }
            const before = await settle();
            const stamp = now();
            await reconnect(resumed, () => corrections.forEach((m) => receive({ ...m, stamp })));
            expect(await settle()).toEqual(before);
            const { messages } = await daemon.api.chatboxes.get(conversation);
            expect(messages.findWhere({ replace_id: typo }).get('body')).toBe('Parting');
        });

        it('sends a correction once, when what it corrects is delivered late', async () => {
            const [typo, fixed, stamp] = [u.getUniqueId(), u.getUniqueId(), now()];
            await new Promise((resolve) => setTimeout(resolve, 5));
            receive({ msgid: fixed, body: 'Parting', replace_id: typo });
            const before = await settle();
            await reconnect(resumed, () => receive({ msgid: typo, body: 'Partnig', stamp }));
            expect(await settle()).toEqual(before);
        });

        it('sends none of our own corrections again', async () => {
            const chat = await daemon.api.chatboxes.get(conversation);
            const { sent_stanzas } = daemon.connection;
            const lastSent = () =>
                sent_stanzas.filter((s) => s.nodeName === 'message' && s.querySelector('body')).at(-1);
            const message = await chat.sendMessage({ body: 'v1' });
            const versions = [lastSent()];
            // The room reflects each version before the next is sent
            await settle();
            for (const body of ['v2', 'v3']) {
                await chat.sendMessage({ body }, { correcting: message });
                versions.push(lastSent());
                await settle();
            }
            const before = await settle();
            const stamp = now();
            await reconnect(resumed, () =>
                versions.forEach((sent) => {
                    const copy = /** @type {Element} */ (sent.cloneNode(true));
                    copy.setAttribute('from', message.get('from'));
                    copy.appendChild(Strophe.xmlElement('delay', { xmlns: 'urn:xmpp:delay', stamp }));
                    daemon.receive(copy);
                }),
            );
            expect(await settle()).toEqual(before);
            expect(message.get('body')).toBe('v3');
        });

        it.each([
            { version: 'the original', earlier: {} },
            { version: 'an earlier correction', earlier: { msgid: 'earlier', replace_id: true } },
        ])('sends a correction once, when it arrives before the archive returns $version', async ({ earlier }) => {
            const [typo, fixed] = [u.getUniqueId(), u.getUniqueId()];
            archive.push({
                id: u.getUniqueId(),
                msgid: earlier.msgid ?? typo,
                replace_id: earlier.replace_id && typo,
                from,
                body: 'Swete sorrow',
                time: now(),
            });
            await reconnect(resumed, () =>
                receive({ msgid: fixed, body: 'Sweet sorrow', replace_id: typo, stanza_id: `a-${fixed}` }),
            );
            const { watched } = await settle();
            expect(watched).toEqual(['Sweet sorrow']);
        });

        it('keeps to a correction when the archive returns an earlier one that was missed', async () => {
            const [typo, missed, fixed] = [u.getUniqueId(), u.getUniqueId(), u.getUniqueId()];
            receive({ msgid: typo, body: 'Swete sorow' });
            await settle();
            const time = now();
            archive.push({ id: `a-${missed}`, msgid: missed, from, body: 'Sweet sorow', time, replace_id: typo });
            await reconnect(resumed, () => receive({ msgid: fixed, body: 'Sweet sorrow', replace_id: typo }));
            expect((await settle()).watched).toEqual(['Swete sorow', 'Sweet sorrow']);
            const { messages } = await daemon.api.chatboxes.get(conversation);
            expect(messages.findWhere({ msgid: typo }).get('body')).toBe('Sweet sorrow');
        });

        it('sends a message that the server delivers late', async () => {
            const stamp = now();
            await reconnect(resumed, () => receive({ msgid: u.getUniqueId(), body: 'While you were out', stamp }));
            const sent = await settle();
            expect(sent).toEqual({ watched: ['While you were out'], inbox: ['While you were out'] });
        });
    });

    it('sends every live correction when our clock is behind that of the server', async () => {
        const msgid = u.getUniqueId();
        const stamp = new Date(Date.now() + 60000).toISOString();
        receive({ msgid, body: 'Partnig', stamp });
        await settle();
        for (const body of ['Partign', 'Parting']) {
            receive({ msgid: u.getUniqueId(), body, replace_id: msgid });
            await settle();
        }
        expect(watched.filter((b) => !b.startsWith('Settled'))).toEqual(['Partnig', 'Partign', 'Parting']);
    });
});
