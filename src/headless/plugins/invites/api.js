import _converse from '../../shared/_converse.js';
import { requestInvite } from './utils.js';

export default {
    /**
     * Invites from our own server (XEP-0401).
     * @namespace api.invites
     * @memberOf api
     */
    invites: {
        /**
         * Asks our server for an invite to register an account on it. The
         * token in it is what {@link api.account.register} takes.
         *
         * A server may ignore the username, in which case the invite's `jid` is null.
         *
         * @method api.invites.create
         * @param {import('./types').InviteOptions} [options]
         * @returns {Promise<import('./types').Invite>}
         * @throws {StanzaError} If the server refused, with the condition as its `name`
         * @throws {TimeoutError} If the server didn't answer
         * @throws {CodedError} With the code `invalid-username` if the username can't be
         *  one, `fields-required` if the server wants a
         *  field we have no value for, such as a username, or `no-invite` if it
         *  accepted the request without giving an invite
         * @example
         * const { token } = await api.invites.create({ username: 'juliet' });
         */
        create({ username } = {}) {
            return requestInvite(_converse.session.get('domain'), username);
        },
    },
};
