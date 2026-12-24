/**
 * Headless's registration API (XEP-0077, XEP-0445), under Node as the daemon
 * hosts it, on a fake server's websocket: a form fetched, filled in and
 * submitted in two steps, as a user interface does it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { api, converse } from '@converse/headless';
import { CAPTCHA_ANSWER, CAPTCHA_IMAGE, startServer } from './xmpp-server.js';

describe('api.account.form', () => {
    /** @type {string} */
    let storage_path;
    /** @type {Awaited<ReturnType<typeof startServer>>|undefined} */
    let server;

    /** @param {Parameters<typeof startServer>[0]} [options] */
    const serve = async (options) => (server = await startServer(options));

    /** @param {Partial<import('@converse/headless').RegistrationFormOptions>} [options] */
    const getForm = (options) =>
        api.account.form.get({ domain: 'montague.lit', service_url: server.url, timeout: 3000, ...options });

    beforeAll(async () => {
        storage_path = await fs.mkdtemp(path.join(os.tmpdir(), 'converse-registration-test-'));
        await converse.initialize({ storage_path, loglevel: 'error', discover_connection_methods: false });
    });

    afterAll(() => fs.rm(storage_path, { recursive: true, force: true }));

    afterEach(async () => {
        await server?.stop();
        server = undefined;
    });

    it('fetches a data form as plain data, without its hidden fields, and submits it with them', async () => {
        await serve({ form: 'xform' });
        const form = await getForm();
        expect(form).toMatchObject({ domain: 'montague.lit', captcha: false, urls: [] });
        // As parsers.parseXForm gives them, for xFormField2TemplateResult to render.
        expect(form.fields).toEqual([
            { var: 'username', label: '', type: 'text', required: true, readonly: false },
            { var: 'password', label: '', required: true, readonly: false },
        ]);

        expect(await api.account.form.submit(form.id, { username: 'Romeo', password: 's3cret' })).toEqual({
            jid: 'romeo@montague.lit',
        });
        expect(server.accounts.get('Romeo')).toBe('s3cret');
        const submitted = server.received.find((x) => x.includes('type="submit"'));
        expect(submitted).toContain('<field var="token"><value>keep-me</value></field>');
    });

    it("sends a list as several values, and the server's FORM_TYPE once", async () => {
        await serve({ form: 'xform' });
        const form = await getForm();
        await api.account.form.submit(form.id, { username: 'romeo', password: 's3cret', langs: ['en', 'it'] });
        const submitted = server.received.find((x) => x.includes('type="submit"'));
        expect(submitted).toContain('<field var="langs"><value>en</value><value>it</value></field>');
        expect(submitted.match(/var="FORM_TYPE"/g)).toHaveLength(1);
    });

    it('lists every field of a legacy form as required, and submits them as elements', async () => {
        await serve({ form: 'legacy' });
        const form = await getForm();
        expect(form).toMatchObject({
            instructions: 'Choose a username and password',
            fields: [
                { var: 'username', type: 'text', required: true },
                { var: 'password', type: 'password', required: true },
            ],
        });
        await api.account.form.submit(form.id, { username: 'romeo', password: 's3cret' });
        expect(server.received.join('')).toContain('<username>romeo</username><password>s3cret</password>');
    });

    it('carries a CAPTCHA image, for a user to solve, and submits the answer', async () => {
        await serve({ form: 'captcha' });
        const form = await getForm();
        expect(form.captcha).toBe(true);
        expect(form.fields.find((f) => f.var === 'ocr')).toMatchObject({
            var: 'ocr',
            required: true,
            uri: { type: 'image/png', data: CAPTCHA_IMAGE },
        });

        const values = { username: 'romeo', password: 's3cret', ocr: CAPTCHA_ANSWER };
        expect(await api.account.form.submit(form.id, values)).toEqual({ jid: 'romeo@montague.lit' });
    });

    it('keeps the form open after a refusal, to be submitted again with other values', async () => {
        await serve();
        await api.account.register({ jid: 'romeo@montague.lit', password: 'first', service_url: server.url });

        const form = await getForm();
        await expect(api.account.form.submit(form.id, { username: 'romeo', password: 'x' })).rejects.toMatchObject({
            condition: 'conflict',
        });
        expect(await api.account.form.submit(form.id, { username: 'juliet', password: 'x' })).toEqual({
            jid: 'juliet@montague.lit',
        });
        // Registered, so closed.
        await expect(api.account.form.submit(form.id, { username: 'tybalt', password: 'x' })).rejects.toMatchObject({
            condition: 'closed',
        });
    });

    it('presents an invite token on the same stream as the registration', async () => {
        await serve({ tokens: ['t0k3n'], invite_only: true });
        const form = await getForm({ token: 't0k3n' });
        await api.account.form.submit(form.id, { username: 'romeo', password: 's3cret' });
        expect(server.accounts.has('romeo')).toBe(true);

        await expect(getForm({ token: 't0k3n' })).rejects.toMatchObject({ condition: 'invalid-token' });
    });

    it('presents an invite token on submitting, once, and keeps the form open if the server refuses it', async () => {
        await serve({ tokens: ['t0k3n'], invite_only: true });
        server.accounts.set('romeo', 'taken');
        const form = await getForm();
        expect(form.invites).toBe(true);

        const submit = (username, token) => api.account.form.submit(form.id, { username, password: 'x' }, { token });
        await expect(submit('romeo')).rejects.toMatchObject({ condition: 'not-allowed' });
        await expect(submit('romeo', 'wrong')).rejects.toMatchObject({
            condition: 'invalid-token',
            text: 'The token provided is either invalid or expired.',
        });
        await expect(submit('romeo', 't0k3n')).rejects.toMatchObject({ condition: 'conflict' });
        expect(await submit('juliet', 't0k3n')).toEqual({ jid: 'juliet@montague.lit' });
        expect(server.received.filter((x) => x.includes('token="t0k3n"'))).toHaveLength(1);
    });

    it("says when a server doesn't announce that it takes invite tokens", async () => {
        await serve();
        const form = await getForm();
        expect(form.invites).toBe(false);
        api.account.form.close(form.id);
    });

    it('closes a form without registering', async () => {
        await serve();
        const form = await getForm();
        api.account.form.close(form.id);
        await expect(api.account.form.submit(form.id, { username: 'romeo', password: 'x' })).rejects.toMatchObject({
            condition: 'closed',
        });
        expect(server.accounts.size).toBe(0);
    });

    it('fails a form whose stream ended at once, rather than timing out', async () => {
        await serve();
        const form = await getForm();
        server.drop();
        await new Promise((resolve) => setTimeout(resolve, 100));
        await expect(api.account.form.submit(form.id, { username: 'romeo', password: 'x' })).rejects.toMatchObject({
            condition: 'closed',
        });
    });

    it('fails a form whose stream the server closed', async () => {
        await serve();
        const form = await getForm();
        server.closeStreams();
        await new Promise((resolve) => setTimeout(resolve, 100));
        await expect(api.account.form.submit(form.id, { username: 'romeo', password: 'x' })).rejects.toMatchObject({
            condition: 'closed',
        });
    });

    it('lists only web pages to register at instead', async () => {
        await serve({ urls: ['https://montague.lit/register', 'data:text/html,x', 'ftp://montague.lit/register'] });
        const form = await getForm();
        expect(form.urls).toEqual(['https://montague.lit/register']);
        api.account.form.close(form.id);
    });

    it("looks up the domain's own URL before the one in the settings, which may be another domain's", async () => {
        await serve();
        const host_meta = (href) =>
            new Response(
                '<XRD xmlns="http://docs.oasis-open.org/ns/xri/xrd-1.0">' +
                    (href ? `<Link rel="urn:xmpp:alt-connections:websocket" href="${href}"/>` : '') +
                    '</XRD>',
            );
        const fetch = vi.spyOn(globalThis, 'fetch');
        api.settings.set({ discover_connection_methods: true, websocket_url: server.url });
        try {
            // Its host-meta names a URL where nothing listens: that's the one tried.
            fetch.mockResolvedValue(host_meta('wss://127.0.0.1:1/xmpp-websocket'));
            await expect(api.account.form.get({ domain: 'capulet.lit', timeout: 3000 })).rejects.toMatchObject({
                condition: expect.stringMatching(/connection-failed|timeout/),
            });
            expect(fetch).toHaveBeenCalledWith('https://capulet.lit/.well-known/host-meta', expect.anything());

            // It names none: the settings' URL is the one left.
            fetch.mockResolvedValue(host_meta());
            const form = await api.account.form.get({ domain: 'montague.lit', timeout: 3000 });
            api.account.form.close(form.id);
        } finally {
            api.settings.set({ discover_connection_methods: false, websocket_url: undefined });
            fetch.mockRestore();
        }
    });
});
