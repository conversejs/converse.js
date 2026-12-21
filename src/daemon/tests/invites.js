import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, converse, errors } from '@converse/headless';
import { ERRORS } from '../protocol.js';
import { whileStarting } from '../session.js';
import { startDaemon } from './harness.js';

const { Strophe } = converse.env;

const INVITE = {
    uri: 'xmpp:juliet@montague.lit?register;preauth=TOKEN',
    token: 'TOKEN',
    jid: 'juliet@montague.lit',
    landing_url: null,
    expires: null,
};

/**
 * A server's refusal, as headless throws it.
 * @param {string} condition
 * @param {string} [text]
 */
function refusal(condition, text) {
    const { documentElement: error } = new DOMParser().parseFromString(
        `<error type="cancel"><${condition} xmlns="${Strophe.NS.STANZAS}"/>${text ? `<text>${text}</text>` : ''}</error>`,
        'text/xml',
    );
    return new errors.StanzaError(/** @type {any} */ (condition), error);
}

describe('invites.create', () => {
    let daemon, client, create;

    beforeEach(async () => {
        daemon = await startDaemon();
        client = await daemon.connect();
        create = vi.spyOn(api.invites, 'create').mockResolvedValue(INVITE);
    });

    afterEach(async () => {
        create.mockRestore();
        client.close();
        await daemon.stop();
    });

    it('returns the invite for a username, or for any', async () => {
        expect(await client.request('invites.create', { username: 'juliet' })).toEqual(INVITE);
        expect(create).toHaveBeenLastCalledWith({ username: 'juliet' });
        await client.request('invites.create');
        expect(create).toHaveBeenLastCalledWith({ username: undefined });
    });

    it('is refused to a restricted connection', async () => {
        const restricted = await daemon.connect({ access: 'restricted' });
        await expect(restricted.request('invites.create')).rejects.toMatchObject({ code: ERRORS.ACCESS_DENIED });
        expect(create).not.toHaveBeenCalled();
        restricted.close();
    });

    it("passes on headless's own errors with their code", async () => {
        create.mockRestore();
        for (const username of ['juliet@montague.lit', '', 'ju liet', 5]) {
            await expect(client.request('invites.create', { username })).rejects.toMatchObject({
                code: ERRORS.INVALID_PARAMS,
                data: { condition: 'invalid-username' },
            });
        }
    });

    it('waits for a login that is under way', async () => {
        const authenticated = vi.spyOn(api.connection, 'authenticated').mockReturnValue(false);
        await expect(client.request('invites.create')).rejects.toMatchObject({ code: ERRORS.NOT_CONNECTED });

        const { promise, resolve } = Promise.withResolvers();
        whileStarting(() => promise);
        const request = client.request('invites.create');
        // Answered after the request above, so that one is waiting by now.
        await client.request('daemon.status');
        expect(create).not.toHaveBeenCalled();
        authenticated.mockRestore();
        resolve(undefined);
        expect(await request).toEqual(INVITE);
    });

    it('names the condition, and what the server said, when it refuses', async () => {
        create.mockRejectedValueOnce(refusal('forbidden', 'Access denied'));
        await expect(client.request('invites.create')).rejects.toMatchObject({
            code: ERRORS.FORBIDDEN,
            message: 'montague.lit doesn\'t let this account create invites (forbidden). It said: "Access denied".',
            data: { condition: 'forbidden' },
        });

        create.mockRejectedValueOnce(refusal('bad-request', 'Maximum number of invites reached'));
        await expect(client.request('invites.create')).rejects.toMatchObject({
            code: ERRORS.INTERNAL_ERROR,
            message:
                'montague.lit refused to create an invite (bad-request). It said: "Maximum number of invites reached".',
            data: { condition: 'bad-request' },
        });

        create.mockRejectedValueOnce(refusal('item-not-found'));
        await expect(client.request('invites.create')).rejects.toMatchObject({
            message:
                "montague.lit doesn't offer account invites (XEP-0401), at least not to this account (item-not-found).",
            data: { condition: 'item-not-found' },
        });
    });

    it("says so when the server doesn't answer", async () => {
        create.mockRejectedValueOnce(new errors.TimeoutError('too slow'));
        await expect(client.request('invites.create')).rejects.toMatchObject({
            code: ERRORS.NOT_CONNECTED,
            message: "montague.lit didn't answer when asked for an invite.",
        });
    });
});
