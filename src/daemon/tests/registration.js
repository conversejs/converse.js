/**
 * Headless's registration API (XEP-0077, XEP-0445), under Node as the daemon
 * hosts it, on a fake server's websocket: a form fetched, filled in and
 * submitted in two steps, as a user interface does it.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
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
        expect(form).toEqual({
            id: expect.any(String),
            domain: 'montague.lit',
            captcha: false,
            urls: [],
            fields: [
                { var: 'username', type: 'text-single', required: true },
                { var: 'password', type: 'text-private', required: true },
            ],
        });

        expect(await api.account.form.submit(form.id, { username: 'Romeo', password: 's3cret' })).toEqual({
            jid: 'romeo@montague.lit',
        });
        expect(server.accounts.get('Romeo')).toBe('s3cret');
        const submitted = server.received.find((x) => x.includes('type="submit"'));
        expect(submitted).toContain('<field var="token"><value>keep-me</value></field>');
    });

    it('lists every field of a legacy form as required, and submits them as elements', async () => {
        await serve({ form: 'legacy' });
        const form = await getForm();
        expect(form).toMatchObject({
            instructions: 'Choose a username and password',
            fields: [
                { var: 'username', type: 'text-single', required: true },
                { var: 'password', type: 'text-private', required: true },
            ],
        });
        await api.account.form.submit(form.id, { username: 'romeo', password: 's3cret' });
        expect(server.received.join('')).toContain('<username>romeo</username><password>s3cret</password>');
    });

    it('carries a CAPTCHA as a data: URI, for a user to solve, and submits the answer', async () => {
        await serve({ form: 'captcha' });
        const form = await getForm();
        expect(form.captcha).toBe(true);
        expect(form.fields.find((f) => f.var === 'ocr')).toEqual({
            var: 'ocr',
            type: 'text-single',
            required: true,
            media: [{ type: 'image/png', uri: `data:image/png;base64,${CAPTCHA_IMAGE}` }],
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
            condition: 'failed',
        });
    });

    it('presents an invite token on the same stream as the registration', async () => {
        await serve({ tokens: ['t0k3n'], invite_only: true });
        const form = await getForm({ token: 't0k3n' });
        await api.account.form.submit(form.id, { username: 'romeo', password: 's3cret' });
        expect(server.accounts.has('romeo')).toBe(true);

        await expect(getForm({ token: 't0k3n' })).rejects.toMatchObject({ condition: 'invalid-token' });
    });

    it('closes a form without registering', async () => {
        await serve();
        const form = await getForm();
        api.account.form.close(form.id);
        await expect(api.account.form.submit(form.id, { username: 'romeo', password: 'x' })).rejects.toMatchObject({
            condition: 'failed',
        });
        expect(server.accounts.size).toBe(0);
    });
});
