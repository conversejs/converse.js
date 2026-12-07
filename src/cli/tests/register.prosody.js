/**
 * Registering an account from the command line on a real Prosody, then
 * logging in with it.
 */
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DOMAIN, WEBSOCKET_URL } from '../../../tests/prosody/server.js';
import { startDaemon } from '../../daemon/tests/real-server.js';
import { EXIT } from '../exit-codes.js';
import { run } from './run.js';

describe('converse accounts register on a real Prosody', () => {
    it('registers an account that a daemon then logs in as, and knows it exists after', async () => {
        const jid = `reg-${crypto.randomBytes(4).toString('hex')}@${DOMAIN}`;
        const password = crypto.randomBytes(12).toString('hex');
        // The daemon's account, with its password in its config file, as register reads it.
        const daemon = await startDaemon({ jid, password }, { register: true });
        try {
            const status = await run(daemon.env, 'daemon', 'status', '--json');
            expect(JSON.parse(status.stdout)).toMatchObject({ connected: true, jid: expect.stringContaining(jid) });

            const again = await run(daemon.env, 'accounts', 'register', '--websocket-url', WEBSOCKET_URL);
            expect(again.code).toBe(EXIT.EXISTS);
        } finally {
            await daemon.stop();
        }
    });
});
