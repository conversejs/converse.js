#!/usr/bin/env node
/**
 * Runs the daemon for the configured account in the foreground until it's
 * stopped by SIGTERM, SIGINT or a client's `daemon.stop` request. Clients
 * normally start it themselves when they find no socket.
 *
 * `CONVERSE_ACCOUNT` names the account. Without it, it's the default one.
 *
 * With `--register`, it registers an account instead and exits, without
 * logging in: what to register is read from stdin, and the outcome written to
 * stdout, each as one line of JSON (see `RegisterRequest` in types.ts).
 */
import { timestampLines } from '../timestamps.js';

if (process.argv[2] === '--register') {
    await register();
} else {
    await serve();
}

async function serve() {
    const { loadConfig } = await import('../config.js');
    const { start } = await import('../daemon.js');

    // Started by a client, the daemon writes to its log file: stamp its lines there,
    // but not in a terminal.
    for (const stream of [process.stdout, process.stderr]) {
        if (!stream.isTTY) timestampLines(stream);
    }

    let daemon;
    try {
        daemon = await start(loadConfig());
    } catch (e) {
        process.stderr.write(`conversed: ${/** @type {Error} */ (e).message}\n`);
        process.exit(1);
    }

    for (const signal of ['SIGTERM', 'SIGINT']) {
        process.once(signal, () => daemon.stop());
    }

    await daemon.stopped;
    process.exit(0);
}

async function register() {
    /** @type {import('../types').RegisterResult|import('../types').RegisterFailure} */
    let outcome;
    try {
        let input = '';
        for await (const chunk of process.stdin) input += chunk;
        const { registerAccount } = await import('../register.js');
        outcome = await registerAccount(JSON.parse(input));
    } catch (e) {
        const { condition, message, fields } = /** @type {any} */ (e);
        outcome = { error: { condition: condition ?? 'error', message, ...(fields ? { fields } : {}) } };
    }
    process.stdout.write(JSON.stringify(outcome) + '\n', () => process.exit('error' in outcome ? 1 : 0));
}
