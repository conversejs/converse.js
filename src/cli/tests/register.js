/**
 * Registering an account from the command line (XEP-0077, XEP-0445): the
 * command, through the `conversed --register` process it starts, on a fake
 * server's websocket, with a fake keyring.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EXIT } from '../exit-codes.js';
import { run } from './run.js';
import { startServer } from '../../daemon/tests/xmpp-server.js';

const JID = 'romeo@montague.lit';

describe('converse accounts register', () => {
    /** @type {string} */
    let dir;
    /** @type {NodeJS.ProcessEnv} */
    let env;
    /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
    let server;

    /** The password the fake keyring holds for a JID, if any. */
    const keyring = (jid) => fs.readFile(path.join(dir, 'keyring', jid), 'utf8').catch(() => undefined);

    /**
     * @param {string} name
     * @param {Record<string, unknown>} config
     */
    const writeAccount = (name, config) =>
        fs.writeFile(path.join(dir, 'config', 'converse', 'accounts', `${name}.json`), JSON.stringify(config));

    /** @param {Parameters<typeof startServer>[0]} [options] */
    const serve = async (options) => (server = await startServer(options));

    beforeEach(async () => {
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'converse-register-test-'));
        await fs.mkdir(path.join(dir, 'config', 'converse', 'accounts'), { recursive: true });
        await fs.mkdir(path.join(dir, 'keyring'));
        // A keyring on secret-tool's command line (and on security's, for macOS): one file per JID.
        const bin = path.join(dir, 'bin');
        await fs.mkdir(bin);
        const keyring_dir = path.join(dir, 'keyring');
        await fs.writeFile(
            path.join(bin, 'secret-tool'),
            '#!/bin/sh\ncase "$1" in\n' +
                `  lookup) cat "${keyring_dir}/$5" 2>/dev/null || exit 1 ;;\n` +
                `  store) cat > "${keyring_dir}/$6" ;;\n` +
                `  clear) rm "${keyring_dir}/$5" ;;\n` +
                'esac\n',
            { mode: 0o755 },
        );
        await fs.writeFile(
            path.join(bin, 'security'),
            '#!/bin/sh\ncase "$1" in\n' +
                `  find-generic-password) cat "${keyring_dir}/$5" 2>/dev/null || exit 1 ;;\n` +
                `  delete-generic-password) rm "${keyring_dir}/$5" ;;\n` +
                `  -i) read -r line; jid=$(echo "$line" | sed 's/.* -a "\\([^"]*\\)".*/\\1/'); ` +
                `echo "$line" | sed 's/.* -w "\\([^"]*\\)".*/\\1/' | tr -d '\\n' > "${keyring_dir}/$jid" ;;\n` +
                'esac\n',
            { mode: 0o755 },
        );
        env = {
            PATH: `${bin}:/usr/bin:/bin`,
            HOME: dir,
            XDG_CONFIG_HOME: path.join(dir, 'config'),
            XDG_RUNTIME_DIR: path.join(dir, 'run'),
            XDG_STATE_HOME: path.join(dir, 'state'),
        };
    });

    afterEach(async () => {
        await server?.stop();
        server = undefined;
        await fs.rm(dir, { recursive: true, force: true });
    });

    it('registers a JID, with a new password that it stores in the keyring first', async () => {
        await serve();
        expect(await run(env, 'accounts', 'register', JID, '--websocket-url', server.url)).toEqual({
            code: EXIT.OK,
            stdout: `Registered ${JID}, with a new password stored in the keyring.\n`,
            stderr: '',
        });
        const password = await keyring(JID);
        expect(password).toMatch(/^[\w-]{32}$/);
        expect(server.accounts.get('romeo')).toBe(password);
        // Never on a command line, where other users could see it.
        expect(server.received.join('')).toContain(`<password>${password}</password>`);
    });

    it('uses the password the keyring has, and fills in a data form, keeping its hidden fields', async () => {
        await serve({ form: 'xform' });
        await fs.writeFile(path.join(dir, 'keyring', JID), 'from-keyring');
        const { code, stdout } = await run(env, 'accounts', 'register', JID, '--websocket-url', server.url, '--json');
        expect(code).toBe(EXIT.OK);
        expect(JSON.parse(stdout)).toEqual({ jid: JID, generated: false });
        expect(server.accounts.get('romeo')).toBe('from-keyring');
        const submitted = server.received.find((x) => x.includes('type="submit"'));
        expect(submitted).toContain('<field var="token"><value>keep-me</value></field>');
    });

    it("registers the account --account names, with its config's websocket URL and password", async () => {
        await serve();
        await writeAccount('agent', {
            jid: JID,
            owner: 'benvolio@montague.lit',
            websocket_url: server.url,
            password: 'from-config',
        });
        const { code, stdout } = await run(env, '--account', 'agent', 'accounts', 'register');
        expect({ code, stdout }).toEqual({ code: EXIT.OK, stdout: `Registered ${JID}.\n` });
        expect(server.accounts.get('romeo')).toBe('from-config');
        expect(await keyring(JID)).toBeUndefined();
    });

    it('registers with an invite token, which the server takes once', async () => {
        await serve({ tokens: ['t0k3n'], invite_only: true });
        expect((await run(env, 'accounts', 'register', JID, '--websocket-url', server.url)).code).toBe(
            EXIT.NOT_REGISTERED,
        );

        const args = ['--websocket-url', server.url, '--token', 't0k3n'];
        expect((await run(env, 'accounts', 'register', JID, ...args)).code).toBe(EXIT.OK);
        const preauth = server.received.find((x) => x.includes('<preauth'));
        expect(preauth).toMatch(/<preauth (?=[^>]*xmlns="urn:xmpp:pars:0")(?=[^>]*token="t0k3n")[^>]*\/>/);

        const { code, stderr } = await run(env, 'accounts', 'register', 'juliet@montague.lit', ...args);
        expect(code).toBe(EXIT.NOT_REGISTERED);
        expect(stderr).toBe(
            "converse: Couldn't register juliet@montague.lit. montague.lit didn't accept the invite token " +
                '(item-not-found): The token provided is either invalid or expired.\n',
        );
    });

    it("says so when the server doesn't take invite tokens", async () => {
        await serve();
        const { code, stderr } = await run(
            env,
            'accounts',
            'register',
            JID,
            '--websocket-url',
            server.url,
            '--token',
            'x',
        );
        expect(code).toBe(EXIT.NOT_REGISTERED);
        expect(stderr).toContain("montague.lit doesn't take invite tokens");
    });

    it('exits with its own code when the account exists already, keeping the password', async () => {
        await serve();
        await run(env, 'accounts', 'register', JID, '--websocket-url', server.url);
        const password = await keyring(JID);

        const { code, stdout, stderr } = await run(
            env,
            'accounts',
            'register',
            JID,
            '--websocket-url',
            server.url,
            '--json',
        );
        expect(code).toBe(EXIT.EXISTS);
        expect(JSON.parse(stdout)).toEqual({
            jid: JID,
            error: { condition: 'conflict', message: 'The account exists already: User already exists' },
        });
        expect(stderr).toBe(`converse: Couldn't register ${JID}. The account exists already: User already exists.\n`);
        expect(await keyring(JID)).toBe(password);
    });

    it('removes a password it made up when the server refuses, since the account may be someone else’s', async () => {
        await serve();
        await run(env, 'accounts', 'register', JID, '--websocket-url', server.url);
        // Someone else's now: this keyring doesn't have its password.
        await fs.rm(path.join(dir, 'keyring', JID));

        const { code } = await run(env, 'accounts', 'register', JID, '--websocket-url', server.url);
        expect(code).toBe(EXIT.EXISTS);
        expect(await keyring(JID)).toBeUndefined();
    });

    it("doesn't attempt a CAPTCHA, and points at invite tokens instead", async () => {
        await serve({ form: 'captcha' });
        const { code, stderr } = await run(env, 'accounts', 'register', JID, '--websocket-url', server.url);
        expect(code).toBe(EXIT.NOT_REGISTERED);
        expect(stderr).toBe(
            `converse: Couldn't register ${JID}. The server wants a CAPTCHA solved to register.\n` +
                '  Ask the server for an invite token, and pass it with --token.\n',
        );
        expect(server.received.some((x) => x.includes('type="set"'))).toBe(false);
    });

    it('names the fields the server wants that it can’t fill in', async () => {
        await serve({ form: 'email' });
        const { code, stdout } = await run(env, 'accounts', 'register', JID, '--websocket-url', server.url, '--json');
        expect(code).toBe(EXIT.NOT_REGISTERED);
        expect(JSON.parse(stdout).error).toEqual({
            condition: 'fields-required',
            message: 'The server wants more than a username and password to register: email',
            fields: ['email'],
        });
    });

    it("says so when the server doesn't offer in-band registration", async () => {
        await serve({ ibr: false });
        const { code, stderr } = await run(env, 'accounts', 'register', JID, '--websocket-url', server.url);
        expect(code).toBe(EXIT.NOT_REGISTERED);
        expect(stderr).toBe(`converse: Couldn't register ${JID}. The server doesn't support in-band registration.\n`);
    });

    it("fails when it can't reach the server", async () => {
        await serve();
        const url = server.url;
        await server.stop();
        server = undefined;
        const { code, stderr } = await run(env, 'accounts', 'register', JID, '--websocket-url', url);
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toMatch(new RegExp(`^converse: Couldn't register ${JID}\\. `));
    });

    it('fails without a websocket URL when the domain advertises none (XEP-0156)', async () => {
        const { code, stderr } = await run(env, 'accounts', 'register', 'romeo@montague.invalid');
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toBe(
            "converse: Couldn't register romeo@montague.invalid. No websocket or BOSH URL for montague.invalid " +
                'was given, and its host-meta (XEP-0156) names none.\n',
        );
    });

    it('refuses a JID that a configured account names, whose config may have the password', async () => {
        await writeAccount('agent', { jid: JID, owner: 'benvolio@montague.lit', password: 'from-config' });
        expect(await run(env, 'accounts', 'register', JID.toUpperCase())).toEqual({
            code: EXIT.ERROR,
            stdout: '',
            stderr:
                `converse: ${JID} is the account "agent": register it with --account agent.` +
                ' Run "converse --help" for usage.\n',
        });
    });

    it('refuses bad usage before doing anything', async () => {
        const cases = [
            [['accounts', 'register', 'romeo'], '"romeo" isn\'t a bare JID such as "agent@example.org".'],
            [['accounts', 'register', JID, 'juliet@capulet.lit'], 'Expected at most one JID.'],
            [['--account', 'agent', 'accounts', 'register', JID], 'Give either a JID or --account, not both.'],
        ];
        for (const [args, message] of cases) {
            expect(await run(env, ...args)).toEqual({
                code: EXIT.ERROR,
                stdout: '',
                stderr: `converse: ${message} Run "converse --help" for usage.\n`,
            });
        }
    });

    it('refuses an agent that was given only a socket', async () => {
        const { code, stderr } = await run(
            { ...env, CONVERSE_SOCKET: path.join(dir, 'sock') },
            'accounts',
            'register',
            JID,
        );
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toContain('Registering an account needs full access.');
    });
});
