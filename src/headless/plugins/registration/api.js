/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import { fetchConnectionMethods, getConnectionServiceURL } from '../../shared/connection/utils.js';
import { RegistrationError } from '../../shared/errors.js';
import { closeForm, openForm, submitForm } from './utils.js';

const { Strophe } = converse.env;

/** The fields {@link api.account.register} fills in itself. */
const OWN_FIELDS = ['username', 'password'];

export default {
    /**
     * Creating an account on an XMPP server, with in-band registration
     * (XEP-0077), on a connection of its own: the session, if any, is left
     * alone.
     *
     * Failures are a {@link RegistrationError}, whose `condition` says why:
     * one of the {@link import('./types').RegistrationCondition} values.
     *
     * @namespace api.account
     * @memberOf api
     */
    account: {
        /**
         * Registers an account with a username and password. A server that
         * wants more, such as a CAPTCHA or an email address, fails with
         * `captcha-required` or `fields-required`: use
         * {@link api.account.form} to fill those in.
         *
         * With a token, it first presents it as an invite (XEP-0445), for a
         * server that only lets invited users register.
         *
         * @method api.account.register
         * @param {import('./types').RegistrationOptions} options
         * @returns {Promise<import('./types').RegistrationResult>}
         * @example
         * await api.account.register({ jid: 'romeo@montague.lit', password: 'secret' });
         */
        async register({ jid, password, token, service_url, timeout }) {
            const bare_jid = Strophe.getBareJidFromJid(jid ?? '').toLowerCase();
            const username = Strophe.getNodeFromJid(bare_jid);
            const domain = Strophe.getDomainFromJid(bare_jid);
            if (!username || !domain) {
                throw new TypeError(`Not a JID with a username, such as "romeo@montague.lit": "${jid}"`);
            }
            if (!password) throw new TypeError('A password is needed to register an account');

            const form = await api.account.form.get({ domain, token, service_url, timeout });
            try {
                if (form.captcha) {
                    throw new RegistrationError('captcha-required', 'The server wants a CAPTCHA solved to register');
                }
                const missing = form.fields
                    .filter((f) => f.required && f.type !== 'fixed' && !OWN_FIELDS.includes(f.var))
                    .map((f) => f.var);
                if (missing.length) {
                    throw new RegistrationError(
                        'fields-required',
                        `The server wants more than a username and password to register: ${missing.join(', ')}`,
                        { fields: missing },
                    );
                }
                if (!form.fields.some((f) => f.var === 'username') || !form.fields.some((f) => f.var === 'password')) {
                    throw new RegistrationError(
                        'unsupported',
                        "The server's registration form asks for no username and password",
                    );
                }
                return await api.account.form.submit(form.id, { username, password });
            } finally {
                api.account.form.close(form.id);
            }
        },

        /**
         * A registration form, for an account whose details a user fills in.
         * The form is tied to the connection it came on, which stays open
         * until the form is submitted successfully or closed.
         *
         * @namespace api.account.form
         * @memberOf api.account
         */
        form: {
            /**
             * Fetches a server's registration form: the fields it asks for,
             * whether it has a CAPTCHA, and its id, for `submit` and `close`.
             *
             * With a token, it first presents it as an invite (XEP-0445).
             *
             * @method api.account.form.get
             * @param {import('./types').RegistrationFormOptions} options
             * @returns {Promise<import('./types').RegistrationForm>}
             * @example
             * const form = await api.account.form.get({ domain: 'montague.lit' });
             * form.fields.map((f) => f.var); // ['username', 'password', 'email']
             */
            async get({ domain, token, service_url, timeout = 20000 }) {
                domain = Strophe.getDomainFromJid(domain ?? '').toLowerCase();
                if (!domain) throw new TypeError('A domain is needed to fetch a registration form');

                // Discovery before the settings: they may hold the URL of
                // another domain, such as the one last logged in to.
                const url = service_url || (await discover(domain)) || getConnectionServiceURL();
                if (!url) {
                    throw new RegistrationError(
                        'no-service-url',
                        `No websocket or BOSH URL for ${domain} was given, and its host-meta (XEP-0156) names none`,
                    );
                }
                return openForm({ url, domain, token, timeout });
            },

            /**
             * Submits a form with the values of its fields, by name, and
             * resolves to the JID registered. If the server refuses, such as
             * for a username that's taken, the form stays open, to be
             * submitted again with other values.
             *
             * With a token, it first presents it as an invite (XEP-0445). A
             * refused token fails with `invalid-token`, and the form stays
             * open. One that was accepted isn't presented again.
             *
             * @method api.account.form.submit
             * @param {string} id - The form's id
             * @param {Record<string, string>} values - Including `username`
             * @param {import('./types').RegistrationSubmitOptions} [options]
             * @returns {Promise<import('./types').RegistrationResult>}
             * @example
             * await api.account.form.submit(form.id, { username: 'romeo', password: 'secret', email: 'r@m.lit' });
             */
            submit(id, values, options) {
                return submitForm(id, values, options);
            },

            /**
             * Closes a form without registering, ending its connection.
             *
             * @method api.account.form.close
             * @param {string} id - The form's id
             */
            close(id) {
                closeForm(id);
            },
        },
    },
};

/**
 * @param {string} domain
 * @returns {Promise<string|undefined>}
 */
async function discover(domain) {
    if (!api.settings.get('discover_connection_methods')) return undefined;
    const { websocket, bosh } = await fetchConnectionMethods(domain);
    // A websocket, where there is one: Node has no BOSH transport.
    return websocket.pop() ?? bosh.pop();
}
