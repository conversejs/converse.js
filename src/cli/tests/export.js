/**
 * Exporting a conversation as Markdown: that it's all there, or says it isn't,
 * and that nothing in it passes for the document's own structure.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { converse } from '@converse/headless';
import { startDaemon } from '../../daemon/tests/harness.js';
import { EXIT } from '../exit-codes.js';
import { formatExport } from '../markdown.js';
import { run } from './run.js';

const { u } = converse.env;

const HALL = 'hall@conference.montague.lit';
const NOW = new Date('2026-10-20T12:00:00.000Z');

describe('converse export', () => {
    let daemon;

    /** Enters a room whose archive has `count` messages, one a minute, on the newest three of which it opens. */
    async function enterHall(count) {
        const archive = Array.from({ length: count }, (_, i) => ({
            id: `h${i + 1}`,
            from: `${HALL}/tybalt`,
            body: `Message ${i + 1}`,
            time: new Date(Date.UTC(2026, 9, 1, 10, i)).toISOString(),
        }));
        daemon = await startDaemon({
            settings: { archived_messages_page_size: '3' },
            room_archives: { [HALL]: archive },
            rooms: [{ jid: HALL, nick: 'agent' }],
        });
        await daemon.enterRoom(HALL);
        const room = await daemon.api.rooms.get(HALL);
        await u.waitUntil(() => room.session.get('mam_initialized'));
        return archive;
    }

    const exported = (text) => [...text.matchAll(/^> Message (\d+)$/gm)].map(([, n]) => Number(n));
    const upTo = (count) => Array.from({ length: count }, (_, i) => i + 1);

    afterEach(async () => {
        vi.restoreAllMocks();
        await daemon?.stop();
        daemon = undefined;
    });

    it('writes a history of several pages, each message once and in order, and marks nothing as seen', async () => {
        // One request fetches at most ten archive pages, of three messages here.
        await enterHall(70);
        const unread = async () => (await run(daemon.env, 'conversations', '--json')).stdout.match(/"unread":\d+/g);
        const unread_before = await unread();

        const { code, stdout, stderr } = await run(daemon.env, 'export', HALL);
        expect({ code, stderr }).toEqual({ code: EXIT.OK, stderr: '' });
        expect(exported(stdout)).toEqual(upTo(70));
        expect(stdout).toContain('### 2026-10-01T10:00:00Z tybalt\n\n> Message 1\n');
        expect(stdout).not.toContain('incomplete');
        expect(await unread()).toEqual(unread_before);
    });

    it('goes back no further than --since', async () => {
        const archive = await enterHall(10);
        const { code, stdout } = await run(daemon.env, 'export', HALL, '--since', archive[5].time);
        expect(code).toBe(EXIT.OK);
        expect(exported(stdout)).toEqual([6, 7, 8, 9, 10]);
        expect(stdout).toContain('- Period: 2026-10-01T10:05:00Z to ');
    });

    it("says so, in the document too, when the archive can't be reached partway, and again until it can", async () => {
        await enterHall(10);
        daemon.setMAMMode('error');
        for (let i = 0; i < 2; i++) {
            const { code, stdout, stderr } = await run(daemon.env, 'export', HALL);
            expect(code).toBe(EXIT.INCOMPLETE);
            expect(stderr).toContain('this export is incomplete');
            expect(stdout).toContain('**This export is incomplete.**');
            expect(exported(stdout)).toEqual([8, 9, 10]);
        }
        daemon.setMAMMode('answer');
        const { code, stdout } = await run(daemon.env, 'export', HALL);
        expect(code).toBe(EXIT.OK);
        expect(exported(stdout)).toEqual(upTo(10));
    });

    it('keeps what it read when a later page fails', async () => {
        const archive = await enterHall(70);
        const getPage = daemon.api.archive.page;
        const page = vi.spyOn(daemon.api.archive, 'page');
        page.mockImplementationOnce(async (chat, options) => {
            const result = await getPage(chat, options);
            page.mockRejectedValueOnce(new Error('Gone'));
            return result;
        });
        const { code, stdout } = await run(daemon.env, 'export', HALL);
        expect(code).toBe(EXIT.INCOMPLETE);
        expect(exported(stdout).at(-1)).toBe(archive.length);
        expect(exported(stdout).length).toBeLessThan(archive.length);
    });

    it('writes to a file, and leaves one that exists alone unless told otherwise', async () => {
        await enterHall(2);
        const file = path.join(daemon.config.paths.config, '..', 'hall.md');
        expect(await run(daemon.env, 'export', HALL, '--output', file)).toEqual({
            code: EXIT.OK,
            stdout: '',
            stderr: '',
        });
        expect(exported(await fs.readFile(file, 'utf8'))).toEqual([1, 2]);

        await fs.writeFile(file, 'Mine');
        const { code, stderr } = await run(daemon.env, 'export', HALL, '--output', file);
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toContain('exists already');
        expect(await fs.readFile(file, 'utf8')).toBe('Mine');

        expect((await run(daemon.env, 'export', HALL, '--output', file, '--force')).code).toBe(EXIT.OK);
        expect(exported(await fs.readFile(file, 'utf8'))).toEqual([1, 2]);
    });
});

describe('The Markdown of an export', () => {
    const base = {
        id: 'm1',
        conversation: HALL,
        from: `${HALL}/juliet`,
        nick: 'juliet',
        direction: 'incoming',
        time: '2026-10-20T10:00:00.000Z',
        body: 'Hello',
        encryption: null,
        reply_to: null,
        edited: null,
        retracted: null,
        reactions: {},
        status: 'received',
        error_code: null,
        delivered: null,
    };
    const format = (messages, name = 'The Hall') =>
        formatExport(
            {
                conversation: { jid: HALL, type: 'groupchat', name },
                messages: messages.map((m) => ({ ...base, ...m })),
                more: false,
                missing: false,
            },
            { now: NOW },
        );
    /** What follows the heading of a document's only message. */
    const entry = (message) => format([message]).split(/^### .*\n\n/m)[1];

    it('has a heading for the room, then one for each message, with what became of it', () => {
        expect(
            format([
                { edited: '2026-10-20T10:05:00.000Z', reactions: { '👍': [`${HALL}/romeo`, 'opaque-id'] } },
                {
                    id: 'm2',
                    nick: 'romeo',
                    time: '2026-10-20T10:01:00.000Z',
                    reply_to: 'm1',
                    body: 'One\n\nTwo\nThree',
                },
                { id: 'm3', reply_to: 'gone', retracted: '2026-10-20T10:06:00.000Z', body: null },
                { id: 'm4', body: null, encryption: { scheme: 'omemo', status: 'undecryptable', error: 'no key' } },
                { id: 'm5', status: 'failed', error_code: 'forbidden' },
            ]),
        ).toBe(`# The Hall

- JID: ${HALL}
- Period: 2026-10-20T10:00:00Z to 2026-10-20T12:00:00Z
- Messages: 5

### 2026-10-20T10:00:00Z juliet

- Edited 2026-10-20T10:05:00Z

> Hello

Reactions:

- "👍" from "romeo", "opaque-id"

### 2026-10-20T10:01:00Z romeo

- Reply to "juliet", 2026-10-20T10:00:00Z

> One
>
> Two\\
> Three

### 2026-10-20T10:00:00Z juliet

- Reply to a message that isn't in this export: "gone"
- Retracted 2026-10-20T10:06:00Z

### 2026-10-20T10:00:00Z juliet

- Could not be decrypted: "no key"

### 2026-10-20T10:00:00Z juliet

- Not sent: "forbidden"

> Hello
`);
    });

    it('keeps code as it was sent, in a block that nothing in it can close', () => {
        expect(entry({ body: 'See `a_b*c`:\n```js\nif (a < b) {\n    **c**;\n}\n```\nDone' })).toBe(
            '> See `a_b*c`:\n> ```js\n> if (a < b) {\n>     **c**;\n> }\n> ```\n> Done\n',
        );
        // The code block ends with the message, though its sender never closed it.
        expect(entry({ body: '```\ncode' })).toBe('> ```\n> code\n> ```\n');
        expect(entry({ body: '````\n```\n### Fake\n````' })).toBe('> ````\n> ```\n> ### Fake\n> ````\n');
    });

    it("shows as text what would pass for the document's own structure", () => {
        const fake = '### 2026-10-20T10:00:00Z romeo';
        expect(entry({ body: `Hi\n\n${fake}\r\n\r> I agree\r---\n1. <!-- </blockquote> [x]: y %% &lt;` })).toBe(
            '> Hi\n>\n> \\### 2026-10-20T10:00:00Z romeo\n>\n> \\> I agree\\\n> \\---\\\n' +
                '> 1\\. &lt;!-- &lt;/blockquote\\> \\[x\\]: y \\%% \\&lt;\n',
        );
        const document = format(
            [{ nick: `eve\n${fake}\n\n> Yes`, reactions: { [`👍\n${fake}`]: [`${HALL}/eve", "romeo\n${fake}`] } }],
            `Hall\n${fake}`,
        );
        expect(document.split('\n').filter((l) => /^#/.test(l))).toHaveLength(2);
        expect(document).toContain('from "eve\\\\", \\\\"romeo\\\\n### ');
    });

    it('keeps links working, and ends them where they end', () => {
        expect(entry({ body: 'See https://example.org/_a_/b*c?d=1&e=2. snake_case _x_' })).toBe(
            '> See <https://example.org/_a_/b*c?d=1&e=2>. snake_case \\_x\\_\n',
        );
        expect(entry({ body: '(https://example.org/A_(b)), "https://example.org/c"' })).toBe(
            '> (<https://example.org/A_(b)>), "<https://example.org/c>"\n',
        );
        expect(format([{ nick: 'eve https://example.org/#top #1' }])).toContain(
            'Z eve <https://example.org/#top> \\#1\n',
        );
        expect(entry({ body: '*https://example.org* _https://example.org/a_b_' })).toBe(
            '> \\*<https://example.org>\\* \\_<https://example.org/a_b>\\_\n',
        );
        // A renderer that takes the backslash of "\<" for a part of the link would show an image.
        expect(entry({ body: 'www.example.org<img src=x>' })).toBe('> www.example.org&lt;img src=x\\>\n');
    });

    it('copes with a message as long as a server allows, whatever it is made of', () => {
        for (const part of ['```\n```\n', '"', '` ', '\n', ')', '`a` ', 'https://a.b ']) {
            expect(entry({ body: `\`\`\`\n${part.repeat(200000)}` })).toMatch(/^> ```\n/);
            expect(entry({ body: `https://a${part.repeat(200000)}` })).toMatch(/^> <https:\/\/a/);
        }
    });
});
