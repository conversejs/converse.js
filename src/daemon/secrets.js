/**
 * The account's password, for the daemon's login, and the passwords of the
 * rooms it joins. Only the daemon imports this: a client never touches them.
 * @module @converse/daemon/secrets
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { parseRooms } from './config.js';

/**
 * The account password: from the config file if it has one, otherwise from
 * the system keyring (see {@link lookupPassword}). The file is read again
 * here, rather than kept in the loaded config, so that the password goes no
 * further than the login.
 * @param {import('./types').Config} config
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string>}
 */
export async function getPassword(config, env = process.env) {
    const password = (await passwordFromFile(config.paths.config)) ?? (await lookupPassword(config.jid, env));
    if (password) return password;

    throw new Error(
        `No password for ${config.jid}. Store one in the system keyring with "${storeHint(config.jid)}", ` +
            `or set "password" in ${config.paths.config}.`,
    );
}

/**
 * The password in an account's config file, if it has one.
 * @param {string} config_path
 * @returns {Promise<string|null>}
 */
export async function passwordFromFile(config_path) {
    const { password } = JSON.parse(await fs.promises.readFile(config_path, 'utf8'));
    return typeof password === 'string' && password ? password : null;
}

/**
 * The password stored in the system keyring for a bare JID: libsecret's
 * `secret-tool` on Linux, `security` on macOS, under service "converse" and
 * the JID as account.
 * @param {string} jid
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<string|null>} Null if there is none, or no keyring tool
 */
export async function lookupPassword(jid, env = process.env) {
    const [cmd, args] =
        process.platform === 'darwin'
            ? ['security', ['find-generic-password', '-s', 'converse', '-a', jid, '-w']]
            : ['secret-tool', ['lookup', 'service', 'converse', 'account', jid]];
    try {
        const { stdout } = await promisify(execFile)(cmd, args, { env });
        return stdout.replace(/\n$/, '') || null;
    } catch {
        // Not installed, or no such entry.
        return null;
    }
}

/**
 * Stores a password in the system keyring for a bare JID, where
 * {@link lookupPassword} finds it. The password goes on the tool's stdin,
 * never on a command line, where other users could see it.
 * @param {string} jid
 * @param {string} password
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
export async function storePassword(jid, password, env = process.env) {
    const [cmd, args, input] =
        process.platform === 'darwin'
            ? // In its interactive mode, `security` reads the command from stdin.
              ['security', ['-i'], `add-generic-password -U -s converse -a "${jid}" -w "${password}"\n`]
            : ['secret-tool', ['store', '--label=Converse', 'service', 'converse', 'account', jid], password];
    await new Promise((resolve, reject) => {
        const child = execFile(cmd, args, { env }, (e, _stdout, stderr) =>
            e
                ? reject(
                      new Error(
                          `Couldn't store the password for ${jid} in the system keyring with ${cmd}` +
                              `${stderr.trim() ? `: ${stderr.trim()}` : `: ${e.message}`}`,
                          { cause: e },
                      ),
                  )
                : resolve(undefined),
        );
        // A tool that exits before reading fails above, rather than with EPIPE here.
        child.stdin.on('error', () => {});
        child.stdin.end(input);
    });
}

/**
 * Removes the password stored in the system keyring for a bare JID.
 * @param {string} jid
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Promise<void>}
 */
export async function deletePassword(jid, env = process.env) {
    const [cmd, args] =
        process.platform === 'darwin'
            ? ['security', ['delete-generic-password', '-s', 'converse', '-a', jid]]
            : ['secret-tool', ['clear', 'service', 'converse', 'account', jid]];
    try {
        await promisify(execFile)(cmd, args, { env });
    } catch (e) {
        throw new Error(`Couldn't remove the password for ${jid} from the system keyring with ${cmd}`, {
            cause: e,
        });
    }
}

/**
 * How to store a password for a JID by hand.
 * @param {string} jid
 */
function storeHint(jid) {
    return process.platform === 'darwin'
        ? `security add-generic-password -s converse -a ${jid} -w`
        : `secret-tool store --label=Converse service converse account ${jid}`;
}

/**
 * The passwords of the rooms that have one under "rooms" in the config file,
 * by room JID. Read from the file, as the account password is, so that they
 * stay out of the loaded config, and checked again, since the file may have
 * changed since {@link loadConfig} read it.
 * @param {import('./types').Config} config
 * @returns {Map<string, string>}
 */
export function getRoomPasswords(config) {
    const { rooms } = JSON.parse(fs.readFileSync(config.paths.config, 'utf8'));
    return parseRooms(rooms, config.paths.config).passwords;
}
