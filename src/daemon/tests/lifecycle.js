import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { converse } from '@converse/headless';
import { stopDaemon } from '../client.js';
import { ERRORS, PROTOCOL_VERSION } from '../protocol.js';
import { start } from '../daemon.js';
import { findDaemon } from '../registry.js';
import { JID, startDaemon } from './harness.js';

const { Strophe, stx, u } = converse.env;

/**
 * Writes raw lines to the socket and collects the parsed responses, for the
 * cases the client library is there to prevent.
 * @param {string} socket_path
 * @param {Object[]} messages
 * @param {number} count - How many responses to wait for.
 */
async function exchange(socket_path, messages, count) {
    const socket = net.createConnection(socket_path);
    const responses = [];
    const { promise, resolve } = Promise.withResolvers();
    readline.createInterface({ input: socket }).on('line', (line) => {
        responses.push(JSON.parse(line));
        if (responses.length === count) resolve(undefined);
    });
    const closed = new Promise((r) => socket.once('close', r));
    messages.forEach((m) => socket.write(JSON.stringify(m) + '\n'));
    await promise;
    return { responses, socket, closed };
}

describe('The daemon', () => {
    let daemon;

    afterEach(async () => {
        await daemon?.stop();
        daemon = undefined;
    });

    it('serves an owner-only socket in the runtime directory', async () => {
        daemon = await startDaemon();
        const { paths } = daemon.config;
        expect(paths.socket.startsWith(`${daemon.env.XDG_RUNTIME_DIR}/`)).toBe(true);
        expect((await fs.stat(paths.socket)).isSocket()).toBe(true);
        expect((await fs.stat(paths.socket)).mode & 0o777).toBe(0o600);
        expect((await fs.stat(paths.runtime_dir)).mode & 0o777).toBe(0o700);
        expect((await fs.readFile(paths.pidfile, 'utf8')).trim()).toBe(String(process.pid));
    });

    it('refuses to start a second time for the same account', async () => {
        daemon = await startDaemon();
        await expect(start(daemon.config)).rejects.toThrow(
            `A daemon for the account "default" is already running (pid ${process.pid}). ` +
                'Stop it with "daemon.stop".',
        );
        // The refused start left the running daemon's files alone.
        await expect(fs.stat(daemon.config.paths.socket)).resolves.toBeTruthy();
        await expect(fs.stat(daemon.config.paths.pidfile)).resolves.toBeTruthy();
    });

    it('refuses to start for a JID that another account is already running', async () => {
        daemon = await startDaemon();
        const { paths } = daemon.config;
        const other = {
            ...daemon.config,
            account: 'other',
            paths: {
                ...paths,
                pidfile: path.join(paths.runtime_dir, 'other.pid'),
                record: path.join(paths.runtime_dir, 'accounts', 'other.json'),
            },
        };
        await expect(start(other)).rejects.toThrow(
            `A daemon for ${daemon.config.jid} is already running, for the account "default" (pid ${process.pid}). ` +
                'Stop it with "daemon.stop".',
        );
        await expect(fs.stat(other.paths.pidfile)).rejects.toThrow('ENOENT');
        await expect(fs.stat(paths.socket)).resolves.toBeTruthy();
        expect(findDaemon(daemon.config)?.pid).toBe(process.pid);
    });

    it("refuses to start from a config that names another host's sockets", async () => {
        daemon = await startDaemon();
        const config = { ...daemon.config, sockets: { socket: '/tmp/tunnel/full.sock', restricted_socket: null } };
        await expect(start(config)).rejects.toThrow(
            `${config.paths.config} names the sockets of a daemon elsewhere ("socket" or "restricted_socket"), ` +
                'so a daemon for it runs on that host, not here.',
        );
        // The refused start left the running daemon's files alone.
        await expect(fs.stat(daemon.config.paths.pidfile)).resolves.toBeTruthy();
    });

    it('replaces a stale pidfile', async () => {
        daemon = await startDaemon();
        const { config } = daemon;
        await daemon.daemon.stop();
        // A pid that can't be running.
        await fs.writeFile(config.paths.pidfile, '2147483646\n');
        daemon.daemon = await start(config);
        expect((await fs.readFile(config.paths.pidfile, 'utf8')).trim()).toBe(String(process.pid));
    });

    it('completes the handshake, naming the protocol, consumer, access level and JID', async () => {
        daemon = await startDaemon();
        const client = await daemon.connect({ consumer: 'tester' });
        expect(client.hello).toEqual({
            protocol: PROTOCOL_VERSION,
            consumer: 'tester',
            access: 'full',
            mode: 'owner_only',
            jid: JID,
        });
        client.close();

        const default_client = await daemon.connect();
        expect(default_client.hello.consumer).toBe('agent');
        default_client.close();
    });

    it('refuses a client speaking another protocol version, and hangs up', async () => {
        daemon = await startDaemon();
        const { responses, closed } = await exchange(
            daemon.config.paths.socket,
            [{ jsonrpc: '2.0', id: 1, method: 'hello', params: { protocol: 99 } }],
            1,
        );
        expect(responses).toEqual([
            {
                jsonrpc: '2.0',
                id: 1,
                error: {
                    code: ERRORS.PROTOCOL_MISMATCH,
                    message:
                        `This daemon speaks protocol version ${PROTOCOL_VERSION} but the client asked for 99. ` +
                        'Upgrade whichever is older; to restart the daemon, stop it with "daemon.stop".',
                    data: { protocol: PROTOCOL_VERSION, see: ['daemon.stop'] },
                },
            },
        ]);
        await closed;
    });

    it('answers nothing but hello before the handshake', async () => {
        daemon = await startDaemon();
        const { responses, socket } = await exchange(
            daemon.config.paths.socket,
            [
                { jsonrpc: '2.0', id: 1, method: 'daemon.status' },
                { jsonrpc: '2.0', id: 2, method: 'hello', params: { protocol: PROTOCOL_VERSION } },
                { jsonrpc: '2.0', id: 3, method: 'no.such.method' },
            ],
            3,
        );
        socket.end();
        // Responses needn't come back in request order; the ids pair them up.
        responses.sort((a, b) => a.id - b.id);
        expect(responses.map((r) => r.error?.code ?? 'ok')).toEqual([
            ERRORS.HELLO_REQUIRED,
            'ok',
            ERRORS.METHOD_NOT_FOUND,
        ]);
        expect(responses[0].error.message).toBe('Send "hello" with the protocol version first.');
    });

    it('rejects lines that are not JSON-RPC requests', async () => {
        daemon = await startDaemon();
        const socket = net.createConnection(daemon.config.paths.socket);
        const lines = [];
        const { promise, resolve } = Promise.withResolvers();
        readline.createInterface({ input: socket }).on('line', (line) => {
            lines.push(JSON.parse(line));
            if (lines.length === 2) resolve(undefined);
        });
        socket.write('not json\n{"id": 7, "method": "hello"}\n');
        await promise;
        socket.end();
        expect(lines.map((l) => [l.id, l.error.code])).toEqual([
            [null, ERRORS.PARSE_ERROR],
            [7, ERRORS.INVALID_REQUEST],
        ]);
    });

    it('reports its status', async () => {
        daemon = await startDaemon();
        const client = await daemon.connect();
        const status = await client.request('daemon.status');
        client.close();
        expect(status).toEqual({
            connected: true,
            authenticated: true,
            jid: JID,
            resumed: false,
            pid: process.pid,
            started: expect.any(String),
            uptime: expect.any(Number),
            rooms: [],
        });
        expect(Date.now() - Date.parse(status.started)).toBeLessThan(10000);
    });

    it('enables message carbons once the server says it supports them', async () => {
        daemon = await startDaemon({ server_features: [Strophe.NS.CARBONS] });
        const { connection } = daemon;
        await u.waitUntil(() =>
            connection.IQ_stanzas.find((iq) => iq.querySelector(`enable[xmlns="${Strophe.NS.CARBONS}"]`)),
        );
    });

    it('answers a last request sent without a newline as the client ends, then closes', async () => {
        daemon = await startDaemon();
        const socket = net.createConnection(daemon.config.paths.socket);
        const lines = [];
        readline.createInterface({ input: socket }).on('line', (line) => lines.push(JSON.parse(line)));
        const closed = new Promise((resolve) => socket.once('close', resolve));

        const hello = { jsonrpc: '2.0', id: 1, method: 'hello', params: { protocol: PROTOCOL_VERSION } };
        const status = { jsonrpc: '2.0', id: 2, method: 'daemon.status' };
        // As `printf '...' | nc -U` sends it: the last line unterminated, then the end of the input.
        socket.end(`${JSON.stringify(hello)}\n${JSON.stringify(status)}`);
        await closed;

        expect(lines.map((l) => [l.id, Object.keys(l.result ?? {}).includes('connected')])).toEqual([
            [1, false],
            [2, true],
        ]);
    });

    it('fails a request made on a connection that has closed, rather than leaving it waiting', async () => {
        daemon = await startDaemon();
        const unavailable = { name: 'DaemonUnavailableError', message: 'The connection to the daemon is closed.' };

        const closed_by_us = await daemon.connect();
        closed_by_us.close();
        await expect(closed_by_us.request('daemon.status')).rejects.toMatchObject(unavailable);

        const closed_by_daemon = await daemon.connect();
        const socket_closed = new Promise((resolve) => closed_by_daemon.socket.once('close', resolve));
        await closed_by_daemon.request('daemon.stop');
        await socket_closed;
        await expect(closed_by_daemon.request('daemon.status')).rejects.toMatchObject(unavailable);
    });

    it('logs out and cleans up when a client asks it to stop', async () => {
        daemon = await startDaemon();
        const { config, connection } = daemon;
        const client = await daemon.connect();
        await expect(client.request('daemon.stop')).resolves.toEqual({});
        await daemon.daemon.stopped;

        expect(daemon.api.connection.connected()).toBeFalsy();
        const unavailable = stx`<presence xmlns="jabber:client" type="unavailable"/>`.tree();
        expect(u.isEqualNode(connection.sent_stanzas.at(-1), unavailable)).toBe(true);
        await expect(fs.stat(config.paths.socket)).rejects.toThrow('ENOENT');
        await expect(fs.stat(config.paths.pidfile)).rejects.toThrow('ENOENT');
    });

    it('still cleans up when logging out fails, so the next daemon can start', async () => {
        daemon = await startDaemon();
        const { config } = daemon;
        const client = await daemon.connect();
        const logout = vi.spyOn(daemon.api.user, 'logout').mockRejectedValue(new Error('server gone'));
        try {
            await expect(client.request('daemon.stop')).resolves.toEqual({});
            await daemon.daemon.stopped;
        } finally {
            logout.mockRestore();
        }
        await expect(fs.stat(config.paths.socket)).rejects.toThrow('ENOENT');
        await expect(fs.stat(config.paths.pidfile)).rejects.toThrow('ENOENT');
    });

    it('is stopped by a client that speaks a newer protocol version', async () => {
        // A daemon from before an upgrade, which only takes its own version.
        const old_version = PROTOCOL_VERSION - 1;
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'converse-'));
        const socket_path = path.join(dir, 'daemon.sock');
        const methods = [];
        const server = net.createServer((socket) => {
            readline.createInterface({ input: socket }).on('line', (line) => {
                const { id, method, params } = JSON.parse(line);
                methods.push(method);
                if (method === 'hello' && params.protocol !== old_version) {
                    const error = {
                        code: ERRORS.PROTOCOL_MISMATCH,
                        message: 'mismatch',
                        data: { protocol: old_version },
                    };
                    socket.end(JSON.stringify({ jsonrpc: '2.0', id, error }) + '\n');
                } else {
                    socket.write(JSON.stringify({ jsonrpc: '2.0', id, result: {} }) + '\n');
                    if (method === 'daemon.stop') socket.end();
                }
            });
        });
        await new Promise((resolve) => server.listen(socket_path, () => resolve(undefined)));
        try {
            await expect(stopDaemon({ env: { CONVERSE_SOCKET: socket_path } })).resolves.toBe('asked');
            expect(methods).toEqual(['hello', 'hello', 'daemon.stop']);
        } finally {
            server.close();
            await fs.rm(dir, { recursive: true, force: true });
        }
    });
});
