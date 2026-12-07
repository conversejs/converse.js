/**
 * The client side of the daemon's socket protocol, shared by the CLI and any
 * other client. Kept free of any `@converse/headless` import, so that a
 * short-lived client doesn't load an XMPP stack.
 * @module @converse/daemon/client
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getSocketFromEnv, loadConfig } from './config.js';
import { pidfileHolder } from './pidfile.js';
import { ERRORS, PROTOCOL_VERSION, RPCError } from './protocol.js';
import { findDaemon } from './registry.js';

export { AccountError, getConfigDir, getConfigPath, getSocketFromEnv, listAccounts, loadConfig } from './config.js';
export { listDaemons } from './registry.js';

const DAEMON_BIN = fileURLToPath(new URL('./bin/conversed.js', import.meta.url));

/**
 * How long to wait for an auto-spawned daemon to open its socket.
 */
const SPAWN_TIMEOUT = 10000;

/**
 * Raised when no daemon answers on the socket (and none could be started).
 */
export class DaemonUnavailableError extends Error {
    name = 'DaemonUnavailableError';

    /**
     * @param {string} message
     * @param {{ cause?: unknown, see?: string[] }} [options] - `see` names the programs or methods the
     *  message quotes, as an {@link RPCError}'s `data.see` does
     */
    constructor(message, { see, ...options } = {}) {
        super(message, options);
        /** @type {{ see: string[] }|undefined} */
        this.data = see ? { see } : undefined;
    }
}

/**
 * Connects to the daemon for the configured account and completes the
 * handshake. If no daemon is running, one is started first, unless
 * `spawn` is false.
 *
 * With `CONVERSE_SOCKET` set, the client connects to that socket instead, and
 * doesn't read the account's config: `access` and `spawn` are then moot. When
 * the config names the sockets, the client connects to those, and never starts
 * a daemon: it runs on another host.
 * @param {import('./types').ConnectOptions} [options]
 * @returns {Promise<Client>}
 */
export async function connect(options) {
    return connectAt(PROTOCOL_VERSION, options);
}

/**
 * {@link connect}, asking for a protocol version that may not be ours, which
 * is only of use to stop a daemon of another version.
 * @param {number} protocol
 * @param {import('./types').ConnectOptions} [options]
 * @returns {Promise<Client>}
 */
async function connectAt(protocol, { consumer, access = 'full', spawn: may_spawn = true, env = process.env } = {}) {
    const socket_from_env = getSocketFromEnv(env);
    if (socket_from_env) {
        let socket;
        try {
            socket = await openSocket(socket_from_env);
        } catch (e) {
            // Without the account's config there's no password to start a daemon with.
            throw new DaemonUnavailableError(
                `No daemon answers on ${socket_from_env}, the socket CONVERSE_SOCKET names (${/** @type {NodeJS.ErrnoException} */ (e).code}). ` +
                    'This client has no account config to start one with: ask the user to start the daemon, ' +
                    'and check that this path is its restricted socket.',
                { cause: e },
            );
        }
        return handshake(socket, socket_from_env, consumer, protocol);
    }

    const config = loadConfig(env);
    if (config.sockets) return connectConfigured(config, access, consumer, protocol);

    // A running daemon is found by its account's name, in case the config's JID changed since it started.
    const sockets = findDaemon(config) ?? config.paths;
    const socket_path = access === 'restricted' ? sockets.restricted_socket : sockets.socket;
    let socket;
    try {
        socket = await openSocket(socket_path);
    } catch (e) {
        if (access === 'full' && (await answers(sockets.restricted_socket))) {
            throw new FullAccessUnreachableError(/** @type {Error} */ (e));
        }
        if (!may_spawn) {
            throw new DaemonUnavailableError(`The daemon for ${config.jid} isn't running. Start it with "conversed".`, {
                cause: e,
                see: ['conversed'],
            });
        }
        socket = await spawnDaemon(config, socket_path, env);
    }
    return handshake(socket, socket_path, consumer ?? config.consumer, protocol);
}

/**
 * The daemon is running, and this client can't reach its full access socket,
 * such as an agent in a sandbox given only the restricted one, or a tunnel
 * that forwards only that one.
 */
class FullAccessUnreachableError extends Error {
    /**
     * @param {Error} [cause]
     */
    constructor(cause) {
        super(
            'This needs full access, and this client can only reach the restricted socket. ' +
                "It is the owner's to do, from a client with full access.",
            { cause },
        );
    }
}

/**
 * Connects to a socket the config names, a daemon's on another host that is
 * forwarded here. A daemon is never started for it: there's none to start on
 * this host.
 * @param {import('./types').Config} config
 * @param {import('./types').Access} access
 * @param {string} [consumer]
 * @param {number} [protocol]
 * @returns {Promise<Client>}
 */
async function connectConfigured(config, access, consumer, protocol) {
    const { socket, restricted_socket } = config.sockets;
    const [key, socket_path] = access === 'restricted' ? ['restricted_socket', restricted_socket] : ['socket', socket];
    const restricted_answers = async () =>
        access === 'full' && restricted_socket !== null && (await answers(restricted_socket));
    if (!socket_path) {
        if (await restricted_answers()) throw new FullAccessUnreachableError();

        throw new DaemonUnavailableError(
            `${config.paths.config} names no "${key}", for ${access} access, and this client doesn't start a ` +
                `daemon when the config names a socket. Add the path of the forwarded socket as "${key}", ` +
                'or remove "socket" and "restricted_socket" to use a daemon on this host.',
        );
    }
    try {
        return await handshake(await openSocket(socket_path), socket_path, consumer ?? config.consumer, protocol);
    } catch (e) {
        if (e instanceof RPCError) throw e;

        if (await restricted_answers()) throw new FullAccessUnreachableError(/** @type {Error} */ (e));

        // A tunnel that's up accepts the connection, and closes it when nothing answers on the other host.
        const reason =
            e instanceof DaemonUnavailableError
                ? 'the connection was closed'
                : /** @type {import('./protocol.js').RPCError} */ (e).code;
        throw new DaemonUnavailableError(
            `No daemon answers on ${socket_path}, the "${key}" that ${config.paths.config} names (${reason}). ` +
                "Check that the tunnel to the daemon's host is up, and that the daemon runs on that host. " +
                "This client doesn't start a daemon when the config names a socket.",
            { cause: e },
        );
    }
}

/**
 * @param {net.Socket} socket
 * @param {string} socket_path - Where the socket was reached
 * @param {string} [consumer] - Unset leaves it to the daemon's config
 * @param {number} [protocol]
 * @returns {Promise<Client>}
 */
async function handshake(socket, socket_path, consumer, protocol = PROTOCOL_VERSION) {
    const client = new Client(socket, socket_path);
    try {
        client.hello = await client.request('hello', { protocol, consumer });
    } catch (e) {
        client.close();
        throw e;
    }
    return client;
}

/**
 * Asks the daemon for the configured account to stop, and waits until it has
 * logged out and released its pidfile. A daemon reached through a socket that
 * `CONVERSE_SOCKET` or the config names may run on another host, where its
 * pidfile is out of reach: for that one, this waits until the daemon has
 * closed the connection.
 *
 * A daemon of another protocol version is stopped too, by speaking its
 * version: every version has had "daemon.stop", so that an upgrade can restart
 * the daemon.
 * @param {Object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @returns {Promise<'stopped'|'asked'|false>} Whether it stopped, was asked to, or wasn't running.
 */
export async function stopDaemon({ env = process.env } = {}) {
    let client;
    try {
        client = await connectToStop(env);
    } catch (e) {
        if (e instanceof DaemonUnavailableError) return false;
        throw e;
    }
    await client.request('daemon.stop');
    const config = getSocketFromEnv(env) ? null : loadConfig(env);
    if (!config || config.sockets) {
        // It closes every connection on its way out.
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(
                () => reject(new Error(`The daemon didn't close the connection within ${SPAWN_TIMEOUT / 1000}s.`)),
                SPAWN_TIMEOUT,
            );
        });
        try {
            await Promise.race([client.closed.catch(() => {}), timeout]);
        } finally {
            clearTimeout(timer);
            client.close();
        }
        return 'asked';
    }
    client.close();

    const { paths } = config;
    const deadline = Date.now() + SPAWN_TIMEOUT;
    while (findDaemon(config) || fs.existsSync(paths.pidfile)) {
        if (Date.now() > deadline) {
            throw new Error(`The daemon didn't stop within ${SPAWN_TIMEOUT / 1000}s. See ${paths.log}.`);
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return 'stopped';
}

/**
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<Client>}
 */
async function connectToStop(env) {
    try {
        return await connect({ spawn: false, env });
    } catch (e) {
        const mismatch = e instanceof RPCError && e.code === ERRORS.PROTOCOL_MISMATCH;
        const protocol = mismatch ? /** @type {{ protocol?: number }} */ (e.data)?.protocol : null;
        if (!Number.isInteger(protocol)) throw e;

        // It hangs up after refusing the handshake, so this is a new connection.
        try {
            return await connectAt(protocol, { spawn: false, env });
        } catch (retry_error) {
            // It answered a moment ago, so don't report it as not running.
            throw new Error(
                `A daemon of protocol version ${protocol} is running, and the connection to stop it failed.`,
                { cause: retry_error },
            );
        }
    }
}

export class Client {
    /** @type {import('./types').Hello} */
    hello;

    #next_id = 1;
    /** @type {Map<number, {resolve: Function, reject: Function}>} */
    #pending = new Map();
    /** @type {Set<(params: import('./types').Event) => void>} */
    #listeners = new Set();
    /** @type {PromiseWithResolvers<never>} */
    #closed = Promise.withResolvers();
    #is_closed = false;

    /**
     * @param {net.Socket} socket
     * @param {string} socket_path - Where it was reached, which may be a forward of another host's socket
     */
    constructor(socket, socket_path) {
        this.socket = socket;
        this.socket_path = socket_path;
        readline
            .createInterface({ input: socket, crlfDelay: Infinity })
            .on('line', (line) => this.#onLine(line))
            // readline passes the socket's errors on, such as writing to a tunnel the other end closed.
            .on('error', () => {});
        socket.on('close', () => {
            this.#is_closed = true;
            const error = new DaemonUnavailableError('The daemon closed the connection.');
            this.#pending.forEach(({ reject }) => reject(error));
            this.#pending.clear();
            this.#closed.reject(error);
        });
        socket.on('error', () => {}); // Surfaced through 'close'
        // Only a client waiting on it sees this, so nothing is left unhandled.
        this.#closed.promise.catch(() => {});
    }

    /**
     * Settles, rejecting with a {@link DaemonUnavailableError}, once the
     * connection closes: for a client waiting on an event when the daemon
     * goes away.
     * @returns {Promise<never>}
     */
    get closed() {
        return this.#closed.promise;
    }

    /**
     * Calls `listener` with each event the daemon sends this connection, from
     * the subscriptions it has made.
     * @param {(event: import('./types').Event) => void} listener
     */
    onEvent(listener) {
        this.#listeners.add(listener);
    }

    /**
     * @param {string} method
     * @param {Record<string, any>} [params]
     * @returns {Promise<any>} The result, or rejects with an {@link RPCError}, or with a
     *  {@link DaemonUnavailableError} if the connection is closed, or closes before the answer.
     */
    request(method, params) {
        // Nothing would ever answer, or reject, a request written to a closed connection.
        if (this.#is_closed || !this.socket.writable) {
            return Promise.reject(new DaemonUnavailableError('The connection to the daemon is closed.'));
        }
        const id = this.#next_id++;
        const { promise, resolve, reject } = Promise.withResolvers();
        this.#pending.set(id, { resolve, reject });
        this.socket.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
        return promise;
    }

    close() {
        this.socket.end();
    }

    /**
     * @param {string} line
     */
    #onLine(line) {
        let message;
        try {
            message = JSON.parse(line);
        } catch {
            return;
        }
        if (message.method === 'event') {
            return this.#listeners.forEach((listener) => listener(message.params));
        }
        if (message.id === null && message.error) {
            // A request the daemon couldn't read far enough to know its id.
            const { code, message: text, data } = message.error;
            this.#pending.forEach(({ reject }) => reject(new RPCError(code, text, data)));
            return this.#pending.clear();
        }
        const pending = this.#pending.get(message.id);
        if (!pending) return;

        this.#pending.delete(message.id);
        if (message.error) {
            const { code, message: text, data } = message.error;
            pending.reject(new RPCError(code, text, data));
        } else {
            pending.resolve(message.result);
        }
    }
}

/**
 * @param {string} socket_path
 * @returns {Promise<net.Socket>}
 */
function openSocket(socket_path) {
    return new Promise((resolve, reject) => {
        const socket = net.createConnection(socket_path);
        socket.once('connect', () => {
            socket.off('error', reject);
            resolve(socket);
        });
        socket.once('error', reject);
    });
}

/**
 * @param {string} socket_path
 * @returns {Promise<boolean>} Whether a daemon accepts connections on it
 */
async function answers(socket_path) {
    // Through a tunnel, the connection is accepted even when nothing answers on the other host.
    try {
        (await handshake(await openSocket(socket_path), socket_path)).close();
        return true;
    } catch (e) {
        return e instanceof RPCError;
    }
}

/**
 * Starts a detached daemon writing to the account's log file, and waits until
 * its socket accepts a connection. Fails early if the daemon exits first,
 * pointing at the log, which says why.
 * @param {import('./types').Config} config
 * @param {string} socket_path - The socket the client is waiting for
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<net.Socket>}
 */
async function spawnDaemon(config, socket_path, env) {
    const { paths } = config;
    fs.mkdirSync(path.dirname(paths.log), { recursive: true });
    const log_fd = fs.openSync(paths.log, 'a', 0o600);
    const child = spawn(process.execPath, [DAEMON_BIN], {
        detached: true,
        stdio: ['ignore', log_fd, log_fd],
        // Named, so that the daemon picks the same account even if which is the default changes.
        env: { ...env, CONVERSE_ACCOUNT: config.account },
    });
    fs.closeSync(log_fd);

    let exit_code = null;
    child.once('exit', (code) => (exit_code = code ?? 1));
    child.unref();

    const deadline = Date.now() + SPAWN_TIMEOUT;
    while (Date.now() < deadline) {
        const holder = await pidfileHolder(paths.pidfile);
        // Ours exits if another client's daemon took the pidfile first. That one serves us too,
        // but not before ours is gone: left starting, it would take the pidfile once the other stops.
        if (exit_code !== null || holder === child.pid) {
            try {
                return await openSocket(socket_path);
            } catch {
                if (exit_code !== null && holder === null) {
                    throw new DaemonUnavailableError(
                        `The daemon exited with code ${exit_code} while starting. See ${paths.log} for why.`,
                    );
                }
            }
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new DaemonUnavailableError(
        `The daemon didn't open ${socket_path} within ${SPAWN_TIMEOUT / 1000}s. See ${paths.log}.`,
    );
}

/**
 * Raised when registering an account fails. `condition` says why: one of
 * headless's `RegistrationCondition` values, or "error" for anything else.
 */
export class RegistrationError extends Error {
    name = 'RegistrationError';

    /** @param {import('./types').RegisterFailure['error']} error */
    constructor({ condition, message, fields }) {
        super(message);
        this.condition = condition;
        this.fields = fields;
    }
}

/**
 * Registers an account (XEP-0077) in a `conversed --register` process of its
 * own, which never logs in, so that a client needn't load headless.
 * @param {import('./types').RegisterRequest} request
 * @param {{ env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<import('./types').RegisterResult>}
 */
export async function register(request, { env = process.env } = {}) {
    const child = spawn(process.execPath, [DAEMON_BIN, '--register'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    // The request, token included, goes on stdin, never on the command line.
    // If the process dies before reading it, its stderr says why, below.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(request));
    const code = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
    });
    const line = stdout.trim().split('\n').pop();
    let outcome;
    try {
        outcome = JSON.parse(line);
    } catch {
        throw new Error(`conversed --register exited with code ${code} and said nothing: ${stderr.trim()}`);
    }
    if (outcome.error) throw new RegistrationError(outcome.error);
    return outcome;
}
