/**
 * Tests for the global `WebSocket` under Node, which the DOM shim makes
 * behave as a browser's does.
 */
import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import '../node-dom.js';

describe('The global WebSocket under Node', () => {
    /** @type {http.Server|undefined} */
    let server;
    afterEach(() => new Promise((resolve) => (server ? server.close(() => resolve(undefined)) : resolve(undefined))));

    it('can be closed while it is still connecting, without throwing an error nobody listens for', async () => {
        // A server that takes the request and never answers it, like one that's starting up.
        server = http.createServer();
        server.on('upgrade', () => {});
        await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
        const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());

        const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, 'xmpp');
        // As Strophe does before it closes a socket.
        socket.onerror = null;
        socket.onclose = null;
        const closed = new Promise((resolve) => socket.addEventListener('close', resolve));
        socket.close();
        await closed;
        expect(socket.readyState).toBe(WebSocket.CLOSED);
    });

    it('still reports errors to onerror', async () => {
        const socket = new WebSocket('ws://127.0.0.1:1/ws', 'xmpp');
        const error = await new Promise((resolve) => (socket.onerror = resolve));
        expect(error).toBeTruthy();
    });
});
