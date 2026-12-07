/**
 * The accounts, and their daemons.
 * @module @converse/cli/commands/daemon
 */
import fsSync from 'node:fs';
import {
    getConfigDir,
    getSocketFromEnv,
    listAccounts,
    listDaemons,
    loadConfig,
    register,
    RegistrationError,
    stopDaemon,
} from '@converse/daemon/client';
import { request, UsageError } from '../context.js';
import { EXIT } from '../exit-codes.js';
import { formatDuration, formatJSON } from '../format.js';
import { flag, option } from '../options.js';

/** @type {Record<string, import('../types').Command>} */
export const DAEMON_COMMANDS = {
    accounts: {
        summary: 'List the configured accounts, and which is the default',
        description:
            'List the configured accounts, one line per account: its name and JID, and "(default)" ' +
            'for the one used when no account is named. Each file accounts/<name>.json is the ' +
            'account <name>. The account "default" is the default, or without it the only account, ' +
            'and with several there is none.',
        examples: ['converse accounts'],
        run({ options, out, err, env }) {
            const accounts = listAccounts(env).map((account) => ({ ...account, jid: readJID(account.config) }));
            if (options.json) {
                accounts.forEach((a) => out(formatJSON(a)));
            } else if (accounts.length) {
                accounts.forEach((a) =>
                    out(`${a.name}  ${a.jid ?? '(no valid "jid")'}${a.default ? '  (default)' : ''}\n`),
                );
            } else {
                err(`No account is configured in ${getConfigDir(env)}.\n`);
            }
            return EXIT.OK;
        },
    },
    'accounts register': {
        summary: 'Register an account on its server (XEP-0077)',
        description:
            'Register an account on its server, with in-band registration, and print its JID. Without a JID, ' +
            "it's the account --account names, or the default one: its JID, websocket URL and password come " +
            'from its config file. Given a JID, no config file is needed.\n\n' +
            'The websocket URL is the one --websocket-url gives, else the config\'s "websocket_url", else ' +
            "the one the JID's domain advertises (XEP-0156). The password is the config file's, else the one " +
            'in the system keyring for the JID. With neither, a new one is made up and stored in the keyring ' +
            'first, so that you never see it, and the daemon finds it there.\n\n' +
            'With --token, it presents an invite token first (XEP-0445), for a server that only lets invited ' +
            'users register. A server that wants a CAPTCHA solved, or fields besides the username and password, ' +
            "is refused, since this can't fill them in. This needs full access.",
        args: [['[jid]', 'The bare JID to register. Without it, the account --account names']],
        options: [
            option('websocket-url', '<url>', 'The websocket URL to register through'),
            option('token', '<invite>', 'An invite token from the server (XEP-0445)'),
        ],
        exits: [EXIT.TIMEOUT, EXIT.NOT_FOUND, EXIT.AMBIGUOUS, EXIT.EXISTS, EXIT.NOT_REGISTERED],
        examples: [
            'converse accounts register --account agent-1',
            'converse accounts register agent-1@example.org --token 3fG9xKq2',
        ],
        run: registerAccount,
    },
    'daemon start': {
        summary: "Start the daemon if it isn't running, and show its status",
        description:
            "Start the daemon if it isn't running, and show its status. Any other command starts it " +
            'too, so this is rarely needed.',
        examples: ['converse daemon start'],
        run: (ctx) => printStatus(ctx, true),
    },
    'daemon status': {
        summary: 'Show whether the daemon is connected, as which JID',
        description:
            'Show whether the daemon is connected, as which JID, its pid, for how long it has ' +
            'been running, and the socket it was reached on, which tells a daemon on another host, ' +
            'through a tunnel, from a local one. The JID is who you are to others. It also names ' +
            "the rooms the daemon is meant to be in but isn't, for example because a room dropped " +
            "it and it hasn't got back in yet. This doesn't start the daemon.\n\n" +
            'With --all, list every running daemon instead, one line per account: its name, the JID ' +
            'it was started as, its pid and for how long it has been running.',
        options: [flag('all', "List every account's running daemon")],
        examples: ['converse daemon status', 'converse daemon status --all'],
        run: (ctx) => (ctx.options.all ? printAllStatuses(ctx) : printStatus(ctx, false)),
    },
    'daemon stop': {
        summary: 'Log out and stop the daemon',
        description:
            'Log out and stop the daemon. Your contacts see you go offline, and rooms see you leave. ' +
            "If the server doesn't answer, the session is kept instead, for the next start to resume, " +
            'and the server ends it later if nothing does. ' +
            'A daemon reached through a socket the config names may be on another host, so for that ' +
            'one this returns once the daemon has closed the connection, and says it was asked to stop.',
        examples: ['converse daemon stop'],
        async run({ options, out, env }) {
            const stopped = await stopDaemon({ env });
            if (options.json) {
                out(formatJSON({ stopped: stopped !== false }));
            } else if (stopped === 'asked') {
                // Its pidfile may be on another host, so the closed connection is all there is to go by.
                out('Asked the daemon to stop. It has closed the connection.\n');
            } else {
                out(stopped ? 'Stopped.\n' : "The daemon wasn't running.\n");
            }
            return EXIT.OK;
        },
    },
};

/**
 * @param {import('../types').Context} ctx
 * @param {boolean} spawn - Whether to start the daemon if it isn't running.
 */
async function printStatus(ctx, spawn) {
    /** @type {import('@converse/daemon/types').Status} */
    const status = await request(ctx, 'daemon.status', {}, { spawn });
    // Which socket was reached tells a daemon through a tunnel from a local one.
    if (ctx.options.json) {
        ctx.out(formatJSON({ ...status, socket: ctx.socket_path }));
    } else {
        let state = 'disconnected';
        if (status.connected) state = status.authenticated === false ? 'logging in' : `connected as ${status.jid}`;
        ctx.out(`${state}, pid ${status.pid}, up ${formatDuration(status.uptime)}, on ${ctx.socket_path}\n`);
        // Older daemons don't say.
        const left_out = (status.rooms ?? []).filter((room) => !room.entered).map((room) => room.jid);
        if (left_out.length) ctx.out(`not in ${left_out.join(', ')}\n`);
    }
    return EXIT.OK;
}

/**
 * Lists the running daemons, of every account, from the records they leave.
 * @param {import('../types').Context} ctx
 */
function printAllStatuses({ options, out, err, env }) {
    const daemons = listDaemons(env).map(({ account, jid, pid, started }) => ({
        account,
        jid,
        pid,
        started,
        uptime: Math.floor((Date.now() - Date.parse(started)) / 1000),
    }));
    if (options.json) {
        daemons.forEach((d) => out(formatJSON(d)));
    } else if (daemons.length) {
        daemons.forEach((d) => out(`${d.account}  ${d.jid}  pid ${d.pid}  up ${formatDuration(d.uptime)}\n`));
    } else {
        err('No daemon is running.\n');
    }
    return EXIT.OK;
}

/**
 * The JID an account's config file names, for listing it. Null if the file
 * can't be read or names none.
 * @param {string} config_path
 * @returns {string|null}
 */
function readJID(config_path) {
    try {
        const { jid } = JSON.parse(fsSync.readFileSync(config_path, 'utf8'));
        return typeof jid === 'string' ? jid.trim().toLowerCase() : null;
    } catch {
        return null;
    }
}

/**
 * The exit code for each reason a registration fails.
 * @type {Partial<Record<import('@converse/headless').RegistrationCondition, number>>}
 */
const EXIT_FOR_CONDITION = {
    conflict: EXIT.EXISTS,
    timeout: EXIT.TIMEOUT,
    'captcha-required': EXIT.NOT_REGISTERED,
    'fields-required': EXIT.NOT_REGISTERED,
    'invalid-token': EXIT.NOT_REGISTERED,
    'not-acceptable': EXIT.NOT_REGISTERED,
    'not-allowed': EXIT.NOT_REGISTERED,
    'rate-limited': EXIT.NOT_REGISTERED,
    unsupported: EXIT.NOT_REGISTERED,
};

/**
 * Registers the account a JID or the config names, in a process of its own.
 * @param {import('../types').Context} ctx
 */
async function registerAccount({ args, options, out, err, env }) {
    // An agent given only a socket mustn't make accounts.
    if (getSocketFromEnv(env)) throw new UsageError('Registering an account needs full access.');
    if (args.length > 1) throw new UsageError('Expected at most one JID.');

    /** @type {import('@converse/daemon/types').RegisterRequest} */
    let req;
    if (args.length) {
        if (options.account) throw new UsageError('Give either a JID or --account, not both.');
        const jid = args[0].trim().toLowerCase();
        if (!/^[^@/\s]+@[^@/\s]+$/.test(jid)) {
            throw new UsageError(`"${args[0]}" isn't a bare JID such as "agent@example.org".`);
        }
        // Its config may have a password, which the daemon would log in with.
        const configured = listAccounts(env).find((a) => readJID(a.config) === jid);
        if (configured) {
            throw new UsageError(
                `${jid} is the account "${configured.name}": register it with --account ${configured.name}.`,
            );
        }
        req = { jid };
    } else {
        const config = loadConfig(env);
        req = { jid: config.jid, config_path: config.paths.config, websocket_url: config.websocket_url };
    }
    if (options['websocket-url']) req.websocket_url = options['websocket-url'];
    if (options.token) req.token = options.token;

    try {
        const result = await register(req, { env });
        if (options.json) {
            out(formatJSON(result));
        } else {
            out(`Registered ${result.jid}${result.generated ? ', with a new password stored in the keyring' : ''}.\n`);
        }
        return EXIT.OK;
    } catch (e) {
        if (!(e instanceof RegistrationError)) throw e;
        if (options.json) {
            out(formatJSON({ jid: req.jid, error: { condition: e.condition, message: e.message, fields: e.fields } }));
        }
        err(`converse: Couldn't register ${req.jid}. ${e.message.replace(/\.$/, '')}.\n`);
        if (e.condition === 'captcha-required') {
            err('  Ask the server for an invite token, and pass it with --token.\n');
        }
        return EXIT_FOR_CONDITION[e.condition] ?? EXIT.ERROR;
    }
}
