/**
 * Exporting a room on a real Prosody, whose archive says in its own way where
 * the history starts.
 */
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MUC_DOMAIN } from '../../../tests/prosody/server.js';
import { registerAccount, startDaemon } from '../../daemon/tests/real-server.js';
import { EXIT } from '../exit-codes.js';
import { run } from './run.js';

describe('converse export on a real Prosody', () => {
    const room = `hall-${crypto.randomUUID().slice(0, 8)}@${MUC_DOMAIN}`;
    let owner, member;

    beforeAll(async () => {
        const [owner_account, member_account] = await Promise.all([registerAccount('owner'), registerAccount('tab')]);
        [owner, member] = await Promise.all([
            startDaemon(owner_account, { access: 'full' }),
            startDaemon(member_account, { access: 'full', settings: { archived_messages_page_size: '3' } }),
        ]);
    });

    afterAll(() => Promise.all([owner?.stop(), member?.stop()]));

    it('has the whole history for someone who joined later, though some of its pages have no messages', async () => {
        expect((await run(owner.env, 'rooms', 'create', room, '--nick', 'jc')).code).toBe(EXIT.OK);
        const send = async (body) =>
            (await owner.requestFull('messages.send', { to: room, body, type: 'groupchat' })).message.id;
        const first = await send('Message 1');
        for (const emoji of ['👍', '🎉', '👀', '🚀', '🙏', '😀', '🤔']) {
            await owner.requestFull('messages.react', { id: first, emoji, conversation: room });
        }
        for (let i = 2; i <= 9; i++) await send(`Message ${i}`);

        expect((await run(member.env, 'rooms', 'join', room, '--nick', 'late')).code).toBe(EXIT.OK);
        const { code, stdout, stderr } = await run(member.env, 'export', room);
        expect({ code, stderr }).toEqual({ code: EXIT.OK, stderr: '' });
        expect([...stdout.matchAll(/^> Message (\d+)$/gm)].map(([, n]) => Number(n))).toEqual([
            1, 2, 3, 4, 5, 6, 7, 8, 9,
        ]);
        // Each reaction repeats the earlier ones, so this one is in whichever of them was applied last.
        expect(stdout).toContain('- "👍" from "jc"');
    });
});
