/**
 * converse: a command line client of the Converse daemon.
 * Each invocation connects to the daemon's socket (starting the daemon if
 * it isn't running), makes its request, prints the result and exits. `watch`
 * alone stays connected, printing what arrives until it's stopped.
 *
 * There are deliberately no options for credentials: they'd end up in shell
 * history and agent transcripts. The account comes from its config file,
 * picked by name with `--account` or `CONVERSE_ACCOUNT`.
 */
import { parseArgs } from 'node:util';
import { AccountError, DaemonUnavailableError, getConfigDir, getSocketFromEnv } from '@converse/daemon/client';
import { ERRORS, RPCError } from '@converse/daemon/protocol';
import pkg from './package.json' with { type: 'json' };
import { COMMANDS } from './commands/index.js';
import { UsageError } from './context.js';
import { EXIT } from './exit-codes.js';
import { formatJSON } from './format.js';
import { commandHelp, overview } from './help.js';
import { parseOptions, unexpectedOptions } from './options.js';

/** The most words a command's name has, such as "rooms config set". */
const MAX_COMMAND_WORDS = 3;

/** Every option any command takes, for the parser. */
const PARSE_OPTIONS = parseOptions(COMMANDS);

/** How the daemon's errors map onto exit codes. Anything else is EXIT.ERROR. */
const EXIT_FOR_ERROR = {
    [ERRORS.NOT_FOUND]: EXIT.NOT_FOUND,
    [ERRORS.AMBIGUOUS]: EXIT.AMBIGUOUS,
    [ERRORS.NOT_JOINED]: EXIT.NOT_JOINED,
    [ERRORS.FORBIDDEN]: EXIT.FORBIDDEN,
};

/**
 * The daemon's errors name the methods, or the program, that help, since its
 * clients aren't all this one, and list them in `data.see`. Those this CLI has
 * a command for are shown as that command.
 */
const COMMAND_FOR = {
    'conversed': 'converse daemon start',
    'daemon.status': 'converse daemon status',
    'daemon.stop': 'converse daemon stop',
    'contacts.list': 'converse contacts',
    'drafts.list': 'converse drafts list',
    'drafts.reject': 'converse drafts reject',
    'messages.list': 'converse read',
    'omemo.devices.list': 'converse omemo devices',
    'rooms.create': 'converse rooms create',
    'rooms.join': 'converse rooms join',
    'schedules.list': 'converse schedules list',
};

/**
 * An error's message, with the methods it names, as its `data.see` lists
 * them, shown as this CLI's commands. Nothing else in it is touched, such as
 * a quoted value that happens to look like a method's name.
 * @param {Error & { data?: unknown }} error
 * @returns {string}
 */
function inCommands({ message, data }) {
    const see = /** @type {{ see?: unknown }} */ (data ?? {}).see;
    const names = Array.isArray(see) ? see.filter((name) => Object.hasOwn(COMMAND_FOR, name)) : [];
    return names.reduce((text, name) => text.replaceAll(`"${name}"`, `"${COMMAND_FOR[name]}"`), message);
}

/**
 * @param {string[]} argv - The arguments after the program name.
 * @param {import('./types').IO} io
 * @returns {Promise<number>} The exit code.
 */
export async function main(argv, io) {
    let parsed;
    try {
        parsed = parseArgs({
            args: argv,
            allowPositionals: true,
            options: PARSE_OPTIONS,
        });
    } catch (e) {
        const lenient = parseArgs({ args: argv, allowPositionals: true, options: PARSE_OPTIONS, strict: false });
        const json = wantsJSON(lenient.values, lenient.positionals);
        printError(`${/** @type {Error} */ (e).message}. Run "converse --help" for usage.`, io, json);
        return EXIT.ERROR;
    }
    const { values, positionals } = parsed;
    const json = wantsJSON(values, positionals);
    // The account goes to the daemon this starts, too.
    if (typeof values.account === 'string') io = { ...io, env: { ...io.env, CONVERSE_ACCOUNT: values.account } };

    if (values.version) {
        io.out(`${pkg.version}\n`);
        return EXIT.OK;
    }
    if (positionals.length === 0 || (positionals[0] === 'help' && positionals.length === 1)) {
        try {
            io.out(overview(COMMANDS, getConfigDir(io.env), getSocketFromEnv(io.env)));
        } catch (e) {
            return reportError(/** @type {Error} */ (e), io, json);
        }
        return EXIT.OK;
    }

    const asking = positionals[0] === 'help';
    const words = asking ? positionals.slice(1) : positionals;
    // Only the table's own entries count: "constructor" and "toString" aren't commands.
    const lookup = (key) => (Object.hasOwn(COMMANDS, key) ? key : undefined);
    // The longest run of leading words that names a command, such as "rooms config set".
    const length = [MAX_COMMAND_WORDS, 2, 1].find((n) => n <= words.length && lookup(words.slice(0, n).join(' ')));
    const command = length ? lookup(words.slice(0, length).join(' ')) : undefined;
    const args = length ? words.slice(length) : [];
    // A group such as "drafts" or "rooms config", given without its subcommand.
    const name = words.join(' ');
    const group = command ? [] : Object.keys(COMMANDS).filter((key) => key.startsWith(`${name} `));
    if (group.length) {
        if (asking || values.help) {
            io.out(group.map((key) => commandHelp(key, COMMANDS[key])).join('\n'));
            return EXIT.OK;
        }
        const subcommands = group.map((key) => key.slice(name.length + 1));
        printError(
            `"${name}" needs one of: ${subcommands.join(', ')}. Run "converse help ${name}" for each one's usage.`,
            io,
            json,
        );
        return EXIT.ERROR;
    }
    if (!command) {
        printError(`unknown command "${positionals.join(' ')}". Run "converse --help" to list commands.`, io, json);
        return EXIT.ERROR;
    }
    if (asking || values.help) {
        // A command that heads a group too, such as "contacts", is shown with the group's.
        const heads = Object.keys(COMMANDS).filter((key) => key.startsWith(`${command} `));
        io.out([command, ...heads].map((key) => commandHelp(key, COMMANDS[key])).join('\n'));
        return EXIT.OK;
    }
    const unexpected = unexpectedOptions(COMMANDS[command], values);
    if (unexpected.length) {
        printError(
            `${command} doesn't take ${unexpected.map((o) => `--${o}`).join(' or ')}. ` +
                `Run "converse help ${command}" for its options.`,
            io,
            json,
        );
        return EXIT.ERROR;
    }
    try {
        return await COMMANDS[command].run({ ...io, args, options: values });
    } catch (e) {
        return reportError(/** @type {Error} */ (e), io, json);
    }
}

/**
 * Whether failures are to be reported as JSON too: with --json, except by a
 * command whose stdout is a stream of events, which an error isn't one of.
 * @param {Record<string, unknown>} values - The options given
 * @param {string[]} positionals
 * @returns {boolean}
 */
function wantsJSON(values, positionals) {
    return values.json === true && !COMMANDS[positionals[0]]?.streams;
}

/**
 * Says why a command failed: on stderr, and as JSON on stdout too, if that's
 * wanted, in the shape `accounts register` reports its failures in.
 * @param {string} message
 * @param {import('./types').IO} io
 * @param {boolean} json
 * @param {string} [condition] - The stanza error condition behind the failure, if there is one
 */
function printError(message, io, json, condition) {
    if (json) io.out(formatJSON({ error: { condition, message } }));
    io.err(`converse: ${message}\n`);
}

/**
 * @param {Error} e
 * @param {import('./types').IO} io
 * @param {boolean} json - Whether to report it as JSON too
 * @returns {number} The exit code.
 */
function reportError(e, io, json) {
    if (e instanceof UsageError) {
        printError(`${e.message} Run "converse --help" for usage.`, io, json);
        return EXIT.ERROR;
    }
    const condition =
        e instanceof RPCError ? /** @type {{ condition?: string }|undefined} */ (e.data)?.condition : undefined;
    printError(inCommands(e), io, json, condition);
    if (e instanceof AccountError) {
        e.candidates.forEach((c) => io.err(`  ${c}\n`));
        return e.reason === 'ambiguous' ? EXIT.AMBIGUOUS : EXIT.NOT_FOUND;
    }
    if (e instanceof RPCError) {
        /** @type {string[]} */
        const candidates = /** @type {{ candidates?: string[] }} */ (e.data)?.candidates ?? [];
        candidates.forEach((c) => io.err(`  ${c}\n`));
        return EXIT_FOR_ERROR[e.code] ?? EXIT.ERROR;
    }
    return e instanceof DaemonUnavailableError ? EXIT.DAEMON_UNAVAILABLE : EXIT.ERROR;
}
