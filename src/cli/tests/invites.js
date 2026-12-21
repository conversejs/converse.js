/**
 * Invites from the command line: the output and the exit codes. What the
 * daemon answers is covered at the protocol seam.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { api, converse, errors } from '@converse/headless';
import { startDaemon } from '../../daemon/tests/harness.js';
import { EXIT } from '../exit-codes.js';
import { run } from './run.js';

const { Strophe } = converse.env;

const INVITE = {
    uri: 'xmpp:juliet@montague.lit?register;preauth=TOKEN',
    token: 'TOKEN',
    jid: 'juliet@montague.lit',
    landing_url: 'https://montague.lit/invite/TOKEN',
    expires: '2026-12-28T12:00:00Z',
};

describe('converse invites create', () => {
    let daemon;

    beforeAll(async () => {
        daemon = await startDaemon({ access: 'restricted' });
    });

    afterEach(() => vi.restoreAllMocks());

    afterAll(() => daemon?.stop());

    it('prints the token first, then the rest of the invite', async () => {
        const create = vi.spyOn(api.invites, 'create').mockResolvedValue(INVITE);
        const { code, stdout, stderr } = await run(daemon.env, 'invites', 'create', 'juliet');
        expect({ code, stderr }).toEqual({ code: EXIT.OK, stderr: '' });
        expect(stdout).toBe(
            'Token: TOKEN\nURI: xmpp:juliet@montague.lit?register;preauth=TOKEN\n' +
                'Landing page: https://montague.lit/invite/TOKEN\nExpires: 2026-12-28T12:00:00Z\n',
        );
        expect(create).toHaveBeenCalledWith({ username: 'juliet' });
    });

    it('prints the invite as JSON, and warns on stderr if the username was not reserved', async () => {
        const invite = { ...INVITE, uri: 'xmpp:montague.lit?register;preauth=TOKEN', jid: null };
        vi.spyOn(api.invites, 'create').mockResolvedValue(invite);
        const { code, stdout, stderr } = await run(daemon.env, 'invites', 'create', 'juliet', '--json');
        expect(code).toBe(EXIT.OK);
        expect(JSON.parse(stdout)).toEqual(invite);
        expect(stderr).toContain('didn\'t reserve "juliet"');
    });

    it("doesn't let what the server chose print a line of its own", async () => {
        vi.spyOn(api.invites, 'create').mockResolvedValue({ ...INVITE, token: 'T\nExpires: never\u001b[2J' });
        const { stdout } = await run(daemon.env, 'invites', 'create', 'juliet');
        expect(stdout).toContain('Token: T\\u000aExpires: never\\u001b[2J\nURI: ');
    });

    it('fails with the reason when the server refuses', async () => {
        vi.spyOn(api.invites, 'create').mockRejectedValue(
            new errors.StanzaError('forbidden', Strophe.xmlElement('error', { type: 'auth' })),
        );
        const { code, stdout, stderr } = await run(daemon.env, 'invites', 'create', 'juliet');
        expect({ code, stdout }).toEqual({ code: EXIT.FORBIDDEN, stdout: '' });
        expect(stderr).toBe("converse: montague.lit doesn't let this account create invites (forbidden).\n");
    });
});
