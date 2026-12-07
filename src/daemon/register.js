/**
 * Registering an account (XEP-0077), in a process of its own that never logs
 * in: `conversed --register`. A client starts it with {@link register} in
 * client.js, since a client doesn't load headless.
 * @module @converse/daemon/register
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { api, converse, errors } from '@converse/headless';
import { deletePassword, lookupPassword, passwordFromFile, storePassword } from './secrets.js';

/**
 * Failures after which the server may have created the account all the same,
 * so that a password made up for it is kept.
 */
const UNCERTAIN = ['timeout', 'connection-failed'];

/**
 * Registers the account: with the password in its config file or the
 * keyring, or with one made up and stored in the keyring first, so that an
 * account the server created always has its password stored. If the server
 * refused, a password made up for it is removed again, since the account
 * isn't ours: it may be someone else's.
 * @param {import('./types').RegisterRequest} request
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<import('./types').RegisterResult>}
 */
export async function registerAccount({ jid, config_path, websocket_url, token }, env = process.env) {
    let password = (config_path ? await passwordFromFile(config_path) : null) ?? (await lookupPassword(jid, env));
    const generated = !password;
    if (generated) {
        password = crypto.randomBytes(24).toString('base64url');
        await storePassword(jid, password, env);
    }

    // Nothing is kept, but headless needs somewhere for its database, and the
    // account's own may be in use by its daemon.
    const storage_path = await fs.mkdtemp(path.join(os.tmpdir(), 'conversed-register-'));
    try {
        await converse.initialize({ storage_path, loglevel: 'error' });
        await api.account.register({ jid, password, token, service_url: websocket_url });
    } catch (e) {
        if (generated && !(e instanceof errors.RegistrationError && UNCERTAIN.includes(e.condition))) {
            await deletePassword(jid, env).catch((d) => console.error(`conversed: ${d.message}`));
        }
        throw e;
    } finally {
        await fs.rm(storage_path, { recursive: true, force: true });
    }
    return { jid, generated };
}
