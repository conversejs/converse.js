/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import { fetchConnectionMethods, getConnectionServiceURL } from '../../shared/connection/utils.js';
import { RegistrationError } from '../../shared/errors.js';
import { register } from './utils.js';

const { Strophe } = converse.env;

export default {
    /**
     * Creating an account on an XMPP server.
     *
     * @namespace api.account
     * @memberOf api
     */
    account: {
        /**
         * Registers an account with in-band registration (XEP-0077), on a
         * connection of its own: the session, if any, is left alone.
         *
         * With a token, it first presents it as an invite (XEP-0445), for a
         * server that only lets invited users register.
         *
         * Fails with a {@link RegistrationError}, whose `condition` says why:
         * one of the {@link import('./types').RegistrationCondition} values.
         * A CAPTCHA is never attempted: a server that asks for one fails
         * with `captcha-required`.
         *
         * @method api.account.register
         * @param {import('./types').RegistrationOptions} options
         * @returns {Promise<import('./types').RegistrationResult>}
         * @example
         * await api.account.register({ jid: 'romeo@montague.lit', password: 'secret' });
         */
        async register({ jid, password, token, service_url, timeout = 20000 }) {
            const bare_jid = Strophe.getBareJidFromJid(jid ?? '').toLowerCase();
            const username = Strophe.getNodeFromJid(bare_jid);
            const domain = Strophe.getDomainFromJid(bare_jid);
            if (!username || !domain) {
                throw new TypeError(`Not a JID with a username, such as "romeo@montague.lit": "${jid}"`);
            }
            if (!password) throw new TypeError('A password is needed to register an account');

            const url = service_url || getConnectionServiceURL() || (await discover(domain));
            if (!url) {
                throw new RegistrationError(
                    'no-service-url',
                    `No websocket or BOSH URL for ${domain} was given, and its host-meta (XEP-0156) names none`,
                );
            }
            await register({ url, domain, username, password, token, timeout });
            return { jid: bare_jid };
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
