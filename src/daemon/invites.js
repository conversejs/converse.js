/**
 * The `invites.*` methods: asking our server for invites to register an
 * account on it. They need full access (see access.js), since an invite lets
 * someone make an account.
 * @module @converse/daemon/invites
 */
import { _converse, api, errors } from '@converse/headless';
import { ERRORS, RPCError } from './protocol.js';
import { awaitConnected } from './session.js';
import { isRefusal, saidIn } from './stanza-errors.js';

/** The conditions a server answers with when it doesn't have the command, or not for us. */
const NOT_OFFERED = ['feature-not-implemented', 'item-not-found', 'service-unavailable'];

/** The codes of headless's own errors about an invite, as the daemon's. */
const CODES = {
    'fields-required': ERRORS.INVALID_PARAMS,
    'invalid-username': ERRORS.INVALID_PARAMS,
    'no-invite': ERRORS.INTERNAL_ERROR,
};

/**
 * Why there's no invite, as an RPCError. An error that isn't about the invite is passed on.
 * @param {unknown} e - What headless threw
 */
function inviteError(e) {
    const domain = _converse.session.get('domain');
    if (e instanceof errors.TimeoutError) {
        return new RPCError(ERRORS.NOT_CONNECTED, `${domain} didn't answer when asked for an invite.`);
    }
    if (e instanceof errors.CodedError && Object.hasOwn(CODES, e.code)) {
        return new RPCError(CODES[e.code], `${e.message}.`, { condition: e.code });
    }
    if (!(e instanceof errors.StanzaError)) return e;

    const condition = e.name;
    const said = saidIn(e);
    if (NOT_OFFERED.includes(condition)) {
        return new RPCError(
            ERRORS.INTERNAL_ERROR,
            `${domain} doesn't offer account invites (XEP-0401), at least not to this account (${condition}).${said}`,
            { condition },
        );
    }
    if (isRefusal(e)) {
        return new RPCError(
            ERRORS.FORBIDDEN,
            `${domain} doesn't let this account create invites (${condition}).${said}`,
            { condition },
        );
    }
    return new RPCError(ERRORS.INTERNAL_ERROR, `${domain} refused to create an invite (${condition}).${said}`, {
        condition,
    });
}

export function inviteMethods() {
    return {
        /**
         * Asks our server for an invite to register an account on it (XEP-0401).
         * @param {Object} [params]
         * @param {string} [params.username] - The username to reserve
         * @returns {Promise<import('@converse/headless').Invite>}
         */
        async 'invites.create'({ username } = {}) {
            await awaitConnected('no invite was created');
            try {
                return await api.invites.create({ username });
            } catch (e) {
                throw inviteError(e);
            }
        },
    };
}
