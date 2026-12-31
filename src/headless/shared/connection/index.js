import log from '@converse/log';
import _converse from '../_converse.js';
import { ANONYMOUS, ANONYMOUS_RESET, BOSH_WAIT, EXTERNAL, LOGOUT } from '../../shared/constants.js';
import { CONNECTION_STATUS } from '../constants.js';
import { MemoryStorageBackend, Strophe } from 'strophe.js';
import { clearSession, endSession, getAuthentication, isResumable, tearDown } from '../../utils/session.js';
import { setUserJID } from '../../utils/init.js';
import { rememberSession } from '../../utils/remembered-session.js';
import { fetchConnectionMethods } from './utils.js';

const RETRY_BASE_DELAY = 3000;
const RETRY_MAX_DELAY = 60000;
// The condition a connection attempt fails with when it didn't finish within `connect_timeout`.
const CONNECT_TIMEOUT = 'connect-timeout';

/**
 * Whether an authentication failure means that the server rejected the
 * credentials, rather than that authenticating failed for now
 * (`temporary-auth-failure`) or that binding a resource failed.
 * @param {Element} [elem] - What Strophe reported the failure with.
 * @returns {boolean}
 */
function isCredentialRejection(elem) {
    // Strophe reports a failure without an element when it gives up on SCRAM
    // itself, for example because the stored keys no longer match the
    // server's, or the server's signature doesn't verify. Retrying won't help.
    if (!elem) return true;

    if (elem.namespaceURI !== Strophe.NS.SASL || elem.localName !== 'failure') return false;

    return !Array.from(elem.children).some((c) => c.localName === 'temporary-auth-failure');
}

/**
 * The Connection class manages the connection to the XMPP server. It's
 * agnostic concerning the underlying protocol (i.e. websocket, long-polling
 * via BOSH or websocket inside a shared worker).
 */
export class Connection extends /** @type {import('../types').StropheConnectionConstructor} */ (Strophe.Connection) {
    // Set once this connection has been given up on. A later one replaces it.
    #finished = false;
    // How many retries have been scheduled since the connection last came up.
    #retries = 0;
    /** @type {ReturnType<typeof setTimeout>|null} */
    #retry_timer = null;
    // When the scheduled retry is due, in milliseconds since the epoch.
    #retry_at = 0;
    // How many logins are getting ready, before Strophe reports on them.
    #preparing = 0;
    // Set when an attempt fails, so that the next one uses the other transport.
    #switch_transport = false;
    // Whether the last authentication failure was the server rejecting the credentials.
    #credentials_rejected = false;
    // Set while an attempt that `retry()` started is underway.
    #retrying = false;
    // Gives up on the attempt that's underway once `connect_timeout` has passed.
    /** @type {ReturnType<typeof setTimeout>|null} */
    #attempt_timer = null;
    // Fails the IQ stanzas that are waiting for a response, one function for each.
    /** @type {Set<() => void>} */
    #pending_iqs = new Set();

    /**
     * @param {string} service - The BOSH or WebSocket service URL.
     * @param {import('strophe.js').ConnectionOptions} options
     */
    constructor(service, options) {
        super(service, options);
        // For new sessions, we need to send out a presence stanza to notify
        // the server/network that we're online.
        // When re-attaching to an existing session we don't need to again send out a presence stanza,
        // because it's as if "we never left" (see onConnectStatusChanged).
        this.send_initial_presence = true;
        // How the user chose to log in, if they did, which reconnecting sticks to.
        /** @type {'login'|'external'|undefined} */
        this.authentication = undefined;
        // Whether this connection has ever been established.
        this.has_connected = false;
        // The bare JID of the session that was loaded from the cache before
        // connecting, because it was remembered from an earlier start-up.
        // It's cleared once that connection has dropped, since what was
        // loaded has been taken over by then (see `isResumed`).
        /** @type {string|null} */
        this.resumed_jid = null;
        // Whether this device remembers the session and can resume it from
        // the cache, either because it was resumed or because it logged in
        // on a trusted device. It's kept through dropped connections,
        // retrying for as long as it's remembered.
        this.remembered = false;
        // Whether the source of the credentials can renew them if the server
        // rejects them, so that logging in is tried again. Set on each attempt
        // to connect (see the `beforeAttemptNonPreboundSession` hook).
        this.renewable_credentials = false;
    }

    /**
     * Reconnects straight away after losing a working connection. After a
     * failed attempt it waits instead, because Strophe still has a disconnect
     * pending which would tear down an attempt that's started straight away.
     *
     * @param {object} [options]
     * @param {boolean} [options.explicit] - Whether this was asked for, rather
     *  than being the response to a failed attempt. It then doesn't interrupt
     *  an attempt that's underway, and doesn't wait out a long backoff.
     */
    requestReconnect({ explicit = false } = {}) {
        if (explicit && this.#isReconnecting()) return;

        const wait =
            !!this.reconnecting ||
            this.status === Strophe.Status.CONNFAIL ||
            this.status === Strophe.Status.RECONNECTING;

        this.setConnectionStatus(Strophe.Status.RECONNECTING, 'The connection has dropped, attempting to reconnect.');
        if (!wait) return this.reconnect();
        return this.#scheduleReconnect(explicit ? RETRY_BASE_DELAY : RETRY_MAX_DELAY);
    }

    /**
     * Retries now, because whatever kept the connection from coming up has
     * gone away, for example the network is back. The waits between retries
     * start from the shortest again.
     *
     * A working connection is checked rather than replaced, since it may have
     * died unnoticed. An attempt that's underway is started anew, since it
     * most likely started while the network was down and may never finish,
     * unless this started it.
     * @returns {Promise<unknown>|void}
     */
    retry() {
        // Nothing to retry before logging in, for example while the login
        // form is shown, also for an account it knows: Strophe hasn't been
        // asked to connect, since there was nothing to log in with.
        if (!this.connect_callback) return;

        this.#retries = 0;
        const { CONNECTED, ATTACHED } = Strophe.Status;
        if ((this.status === CONNECTED || this.status === ATTACHED) && this.authenticated) {
            /**
             * Triggered when a working connection should be checked, because
             * it may have died unnoticed, for example while the network was
             * down. The ping plugin pings the server, which reconnects if
             * the ping times out.
             * @event _converse#checkConnection
             */
            return _converse.api.trigger('checkConnection');
        }
        // Getting ready to log in, so it hasn't tried the network yet.
        if (this.#preparing) return;

        const attempting = this.status === Strophe.Status.CONNECTING || this.status === Strophe.Status.AUTHENTICATING;
        if (attempting && this.#retrying) return;

        // A retry that's already due this soon isn't put off.
        const is_due = this.#retry_timer !== null && this.#retry_at - Date.now() <= RETRY_BASE_DELAY;
        if (!attempting && is_due) return;

        this.#cancelScheduledReconnect();
        this.#retrying = true;
        if (attempting) {
            // An attempt that's underway hasn't failed, so there's no
            // disconnect pending that would tear down one started straight
            // away. It's dropped first.
            this.#abortAttempt();
            return this.reconnect();
        }
        return this.requestReconnect({ explicit: true });
    }

    /**
     * Drops the attempt that's underway, so that nothing of it carries over:
     * its socket or BOSH requests, and its handlers, such as those of its
     * SASL exchange. Strophe isn't asked to disconnect, since it would report
     * that as a failed attempt.
     */
    #abortAttempt() {
        this.#clearAttemptTimer();
        this._proto._abortAllRequests();
        this._proto._doDisconnect();
        this.reset();
    }

    /**
     * Times each attempt that Strophe reports on, so that one the server never
     * answers, for example while it restarts, doesn't wait forever: Strophe
     * has no timeout for opening a connection or logging in. Strophe reports
     * an attempt as connecting once, when it starts, and it lasts through
     * authenticating and binding a resource, until it connects or fails.
     * @param {number} status
     */
    #timeAttempt(status) {
        const { CONNECTING, AUTHENTICATING, BINDREQUIRED } = Strophe.Status;
        if (status === CONNECTING) {
            this.#startAttemptTimer();
        } else if (status !== AUTHENTICATING && status !== BINDREQUIRED) {
            this.#clearAttemptTimer();
        }
    }

    #startAttemptTimer() {
        this.#clearAttemptTimer();
        const timeout = _converse.api.settings.get('connect_timeout');
        if (!timeout) return;
        this.#attempt_timer = setTimeout(() => {
            this.#attempt_timer = null;
            // Given up on, or a new attempt is getting ready that will be timed
            // itself, or another connection has replaced this one, for example
            // to log in to another domain.
            if (this.#finished || this.#preparing || _converse.api.connection.get() !== this) return;
            log.warn(`Gave up on a connection attempt that didn't finish within ${timeout} ms`);
            this.#abortAttempt();
            // Reported as Strophe reports an attempt that fails, so that it's
            // retried, or given up on, in the same way.
            this.onConnectStatusChanged(Strophe.Status.CONNFAIL, CONNECT_TIMEOUT);
            this.onConnectStatusChanged(Strophe.Status.DISCONNECTED, CONNECT_TIMEOUT);
        }, timeout);
    }

    #clearAttemptTimer() {
        if (this.#attempt_timer !== null) clearTimeout(this.#attempt_timer);
        this.#attempt_timer = null;
    }

    /**
     * Whether a reconnection attempt has started and hasn't succeeded or failed yet.
     * @returns {boolean}
     */
    #isReconnecting() {
        if (this.#preparing) return true;
        if (!this.reconnecting) return false;
        return this.status === Strophe.Status.CONNECTING || this.status === Strophe.Status.AUTHENTICATING;
    }

    /**
     * Retries the connection after a delay, which doubles with each retry up
     * to {@link RETRY_MAX_DELAY}. While a retry is scheduled, further calls do
     * nothing, unless it's due later than `max_delay` from now, in which case
     * it's brought forward.
     * @param {number} [max_delay]
     */
    #scheduleReconnect(max_delay = RETRY_MAX_DELAY) {
        const is_scheduled = this.#retry_timer !== null;
        if (is_scheduled && this.#retry_at - Date.now() <= max_delay) return;

        this.#cancelScheduledReconnect();
        const delay = Math.min(RETRY_BASE_DELAY * 2 ** this.#retries, max_delay);
        if (!is_scheduled) this.#retries += 1;
        this.#retry_at = Date.now() + delay;
        this.#retry_timer = setTimeout(() => {
            this.#retry_timer = null;
            this.reconnect();
        }, delay);
    }

    #cancelScheduledReconnect() {
        if (this.#retry_timer !== null) clearTimeout(this.#retry_timer);
        this.#retry_timer = null;
    }

    /** @param {Element} body */
    xmlInput(body) {
        log.debug('%c%s', 'color: darkgoldenrod', body.outerHTML);
    }

    /** @param {Element} body */
    xmlOutput(body) {
        log.debug('%c%s', 'color: darkcyan', body.outerHTML);
    }

    async bind() {
        const { api } = _converse;
        /**
         * Synchronous event triggered before we send an IQ to bind the user's
         * JID resource for this session.
         * @event _converse#beforeResourceBinding
         */
        await api.trigger('beforeResourceBinding', { 'synchronous': true });
        super.bind();
    }

    /**
     * Adds support for XEP-0156 by querying the XMPP server for alternate
     * connection methods. This allows users to use the websocket or BOSH
     * connection of their own XMPP server instead of a proxy provided by the
     * host of Converse.js.
     * @method Connection.discoverConnectionMethods
     * @param {string} domain
     */
    async discoverConnectionMethods(domain) {
        const { api } = _converse;
        const { websocket, bosh } = await fetchConnectionMethods(domain);
        if (websocket.length === 0 && bosh.length === 0) return;

        // TODO: support multiple endpoints
        api.settings.set('websocket_url', websocket.pop());
        api.settings.set('bosh_service_url', bosh.pop());
        this.service = api.settings.get('websocket_url') || api.settings.get('bosh_service_url');
        this.setProtocol();
    }

    /**
     * Establish a new XMPP session by logging in with the supplied JID and
     * password.
     * @param {String} jid
     * @param {String} password
     * @param {import('strophe.js').ConnectCallback} [callback]
     */
    async connect(jid, password, callback) {
        const { __, api } = _converse;

        if (api.settings.get('discover_connection_methods')) {
            const domain = Strophe.getDomainFromJid(jid);
            await this.whilePreparing(() => this.discoverConnectionMethods(domain));
            // Logged out of while looking up how to connect.
            if (this.#finished) return;
        }
        if (!api.settings.get('bosh_service_url') && !api.settings.get('websocket_url')) {
            // If we don't have a connection URL, we show an input for the user
            // to manually provide it.
            api.settings.set('show_connection_url_input', true);
            (callback || this.onConnectStatusChanged.bind(this))(
                Strophe.Status.DISCONNECTED,
                __('Could not automatically determine a connection URL'),
            );
            return;
        }
        super.connect(jid, password, callback || this.onConnectStatusChanged, BOSH_WAIT);
    }

    /**
     * Strophe prefers mechanisms that need a password, and would try them
     * without one, so EXTERNAL is singled out when logging in with it.
     * @param {InstanceType<typeof import('strophe.js').Strophe.SASLMechanism>[]} matched - The mechanisms that the server offers.
     */
    authenticate(matched) {
        if (getAuthentication(_converse) !== EXTERNAL) return super.authenticate(matched);

        const external = matched.filter((m) => m.mechname === 'EXTERNAL');
        if (external.length) return super.authenticate(external);

        this._changeConnectStatus(Strophe.Status.CONNFAIL, Strophe.ErrorCondition.NO_AUTH_MECH);
        this._doDisconnect();
    }

    /**
     * Strophe forgets about the IQ stanzas that are waiting for a response when
     * the connection drops, so we keep track of them to fail them ourselves.
     * The error callback then gets `null`, the same as for a timeout.
     * @param {Element|import('strophe.js').Builder} iq
     * @param {(stanza: Element) => any} [callback]
     * @param {(stanza: Element|null) => any} [errback]
     * @param {number} [timeout]
     * @returns {string}
     */
    sendIQ(iq, callback, errback, timeout) {
        if (!errback) return super.sendIQ(iq, callback, errback, timeout);

        const fail = () => errback(null);
        this.#pending_iqs.add(fail);
        return super.sendIQ(
            iq,
            (stanza) => {
                this.#pending_iqs.delete(fail);
                callback?.(stanza);
            },
            (stanza) => {
                this.#pending_iqs.delete(fail);
                errback(stanza);
            },
            timeout,
        );
    }

    #failPendingIQs() {
        const pending = [...this.#pending_iqs];
        this.#pending_iqs.clear();
        // Once the session is over, what waits for a response is torn down with it.
        if (!this.#finished) pending.forEach((fail) => fail());
    }

    /**
     * @param {string|null} [condition]
     */
    _doDisconnect(condition) {
        super._doDisconnect(condition);
        this.#failPendingIQs();
    }

    reset() {
        super.reset();
        this.#failPendingIQs();
    }

    /**
     * @param {string} [reason]
     */
    disconnect(reason) {
        super.disconnect(reason);
        this.send_initial_presence = true;
    }

    /**
     * Switch to a different transport if a service URL is available for it.
     *
     * When reconnecting with a new transport, we call setUserJID
     * so that a new resource is generated, to avoid multiple
     * server-side sessions with the same resource.
     *
     * We also call `_proto._doDisconnect` so that connection event handlers
     * for the old transport are removed.
     */
    async switchTransport() {
        const { api } = _converse;

        const bare_jid = _converse.session.get('bare_jid');
        if (api.connection.isType('websocket') && api.settings.get('bosh_service_url')) {
            await setUserJID(bare_jid);
            this._proto._doDisconnect();
            this._proto = new Strophe.Bosh(this);
            this.service = api.settings.get('bosh_service_url');
        } else if (api.connection.isType('bosh') && api.settings.get('websocket_url')) {
            if (api.settings.get('authentication') === ANONYMOUS) {
                // When reconnecting anonymously, we need to connect with only
                // the domain, not the full JID that we had in our previous
                // (now failed) session.
                await setUserJID(api.settings.get('jid'));
            } else {
                await setUserJID(bare_jid);
            }
            this._proto._doDisconnect();
            this._proto = new Strophe.Websocket(this);
            this.service = api.settings.get('websocket_url');
        }
    }

    /**
     * Runs what gets a login ready, before Strophe is asked to connect. Until
     * it's done, `retry()` leaves the login alone.
     * @template T
     * @param {() => Promise<T>} prepare
     * @returns {Promise<T>}
     */
    async whilePreparing(prepare) {
        this.#preparing += 1;
        try {
            return await prepare();
        } finally {
            this.#preparing -= 1;
        }
    }

    reconnect() {
        return this.whilePreparing(() => this.#prepareAndLogIn());
    }

    async #prepareAndLogIn() {
        const { api } = _converse;

        log.debug('RECONNECTING: the connection has dropped, attempting to reconnect.');
        this.reconnecting = true;
        // A rejection is about the attempt that failed, not this one.
        this.#credentials_rejected = false;
        if (this.has_connected) this.resumed_jid = null;
        await tearDown(_converse);
        if (this.#finished) return;

        const conn_status = _converse.state.connfeedback.get('connection_status');
        if (this.#switch_transport) {
            this.#switch_transport = false;
            await this.switchTransport();
        } else if (conn_status === Strophe.Status.AUTHFAIL && api.settings.get('authentication') === ANONYMOUS) {
            // When reconnecting anonymously, we need to connect with only
            // the domain, not the full JID that we had in our previous
            // (now failed) session.
            await setUserJID(api.settings.get('jid'));
        }
        if (this.#finished) return;

        /**
         * Triggered when the connection has dropped, but Converse will attempt
         * to reconnect again.
         * @event _converse#will-reconnect
         */
        api.trigger('will-reconnect');

        if (api.settings.get('authentication') === ANONYMOUS) {
            // The server gives out a new account, so the old one's session is reset.
            await clearSession(_converse, ANONYMOUS_RESET);
            if (this.#finished) return;
        }
        const jid = _converse.session.get('jid');
        return api.user.login(jid);
    }

    /**
     * Called as soon as a new connection has been established, either
     * by logging in or by attaching to an existing BOSH session.
     * @method Connection.onConnected
     * @param {Boolean} [reconnecting] - Whether Converse.js reconnected from an earlier dropped session.
     */
    async onConnected(reconnecting) {
        const { api } = _converse;

        delete this.reconnecting;
        if (this.isType('bosh')) {
            // Solves problem of returned PubSub BOSH response not received by browser
            this.flush();
        }

        await setUserJID(this.jid);

        // Save the current JID in persistent storage so that we can attempt to
        // recreate the session from SCRAM keys
        if (_converse.state.config.get('trusted')) {
            await rememberSession(_converse.session.get('bare_jid'), getAuthentication(_converse));
        }
        this.remembered = isResumable(_converse);

        /**
         * Synchronous event triggered after we've sent an IQ to bind the
         * user's JID resource for this session.
         * @event _converse#afterResourceBinding
         */
        await api.trigger('afterResourceBinding', reconnecting, { 'synchronous': true });

        if (reconnecting) {
            /**
             * After the connection has dropped and converse.js has reconnected.
             * Any Strophe stanza handlers (as registered via `converse.listen.stanza`) will
             * have to be registered anew.
             * @event _converse#reconnected
             * @example _converse.api.listen.on('reconnected', () => { ... });
             */
            api.trigger('reconnected');
        } else {
            /**
             * Triggered after the connection has been established and Converse
             * has got all its ducks in a row.
             * @event _converse#initialized
             */
            api.trigger('connected');
        }
    }

    /**
     * Used to keep track of why we got disconnected, so that we can
     * decide on what the next appropriate action is (in onDisconnected)
     * @param {Number|'logout'} [cause] - The status number as received from Strophe.
     * @param {String} [reason] - An optional user-facing message as to why
     *  there was a disconnection.
     * @param {Boolean} [override] - An optional flag to replace any previous
     *  disconnection cause and reason.
     * @param {String} [message] - What to tell the user, if `reason` is an error condition.
     */
    setDisconnectionCause(cause, reason, override, message = reason) {
        if (cause === undefined) {
            delete this.disconnection_cause;
            delete this.disconnection_reason;
            delete this.disconnection_message;
        } else if (this.disconnection_cause === undefined || override) {
            this.disconnection_cause = cause;
            this.disconnection_reason = reason;
            this.disconnection_message = message;
        }
    }

    /**
     * @param {Number} [status] - The status number as received from Strophe.
     * @param {String} [message] - An optional user-facing message
     */
    setConnectionStatus(status, message) {
        this.status = status;
        const { CONNECTING, AUTHENTICATING, RECONNECTING } = Strophe.Status;
        if (status !== CONNECTING && status !== AUTHENTICATING && status !== RECONNECTING) {
            // The attempt that `retry()` started has succeeded or failed.
            this.#retrying = false;
        }
        _converse.state.connfeedback.set({ connection_status: status, message });
    }

    async finishDisconnection() {
        this.#finished = true;
        this.#cancelScheduledReconnect();
        this.#clearAttemptTimer();
        this.setConnectionStatus(Strophe.Status.DISCONNECTED, this.disconnection_message);
        const { api } = _converse;
        // Properly tear down the session so that it's possible to manually connect again.
        log.debug('DISCONNECTED');
        delete this.reconnecting;
        this.reset();
        tearDown(_converse);
        await clearSession(_converse);
        // The server rejected the credentials of a remembered session, or
        // there are none left to log in with, so it ends as if the user had
        // logged out, and isn't resumed on the next start-up.
        const ends = this.remembered && this.disconnection_cause === Strophe.Status.AUTHFAIL;
        const reason = this.#credentials_rejected
            ? _converse.__(
                  'Your session has ended, because your saved login is no longer accepted. Please log in again.',
              )
            : this.disconnection_reason;
        api.connection.destroy();

        /**
         * Triggered after converse.js has disconnected from the XMPP server.
         * @event _converse#disconnected
         * @memberOf _converse
         * @example _converse.api.listen.on('disconnected', () => { ... });
         */
        api.trigger('disconnected');
        if (ends) await endSession(_converse, { reason });
    }

    /**
     * Whether to stop trying a connection that was never established, so that
     * for example a wrong address is reported instead of being retried forever.
     * One retry is still made after a failure, since it may use the other transport.
     * @returns {boolean}
     */
    #shouldGiveUp() {
        const { api } = _converse;
        if (this.has_connected || this.remembered || api.settings.get('retry_initial_connection')) return false;

        return this.status === Strophe.Status.CONNECTING || !!this.reconnecting;
    }

    /**
     * Whether the reason for this disconnection is one that retrying can't fix.
     * @returns {boolean}
     */
    #isUnrecoverable() {
        const reason = this.disconnection_reason;
        if (reason === 'remote-connection-failed') {
            // A gateway reports this while its XMPP server is down, which
            // `retry_initial_connection` and a remembered session wait out.
            if (this.remembered) return false;
            return this.has_connected || !_converse.api.settings.get('retry_initial_connection');
        }
        return (
            this.disconnection_cause === LOGOUT ||
            reason === Strophe.ErrorCondition.NO_AUTH_MECH ||
            reason === 'host-unknown' ||
            reason === 'not-well-formed'
        );
    }

    /**
     * Gets called once strophe's status reaches Strophe.Status.DISCONNECTED.
     * Will either start a teardown process for converse.js or attempt
     * to reconnect.
     * @method onDisconnected
     */
    onDisconnected() {
        // Strophe can report a failed attempt as disconnected more than once.
        if (this.#finished) return;

        // The attempt that `retry()` started, if any, has ended.
        this.#retrying = false;

        const { api } = _converse;
        if (api.settings.get('auto_reconnect')) {
            if (this.disconnection_cause === Strophe.Status.AUTHFAIL) {
                if (this.renewable_credentials || api.settings.get('authentication') === ANONYMOUS) {
                    // If the credentials can be renewed, for example expirable
                    // tokens from a plugin, we reconnect with new ones.
                    //
                    // If `authentication` is anonymous, we reconnect because we
                    // might have tried to attach with stale BOSH session tokens
                    // or with a cached JID and password
                    return this.requestReconnect();
                } else if (this.remembered && !this.#credentials_rejected) {
                    // A remembered session only ends when the server rejects its
                    // credentials, not when authenticating fails for now
                    // (`temporary-auth-failure`) or binding a resource fails.
                    return this.requestReconnect();
                } else {
                    return this.finishDisconnection();
                }
            } else if (this.#shouldGiveUp()) {
                const { __ } = _converse;
                this.setConnectionStatus(
                    Strophe.Status.CONNFAIL,
                    __('An error occurred while connecting to the chat server.'),
                );
                return this.finishDisconnection();
            } else if (this.#isUnrecoverable()) {
                return this.finishDisconnection();
            }
            this.requestReconnect();
        } else {
            return this.finishDisconnection();
        }
    }

    /**
     * Callback method called by Strophe as the Connection goes
     * through various states while establishing or tearing down a
     * connection.
     * @param {Number} status
     * @param {String} [condition]
     * @param {Element} [elem] - The stanza that caused the change, for example a SASL `<failure>`.
     */
    onConnectStatusChanged(status, condition, elem) {
        // Tearing down a connection that has been given up on still reports
        // on it, which would overwrite the reason it ended with.
        if (this.#finished) return;

        this.#timeAttempt(status);
        const { __ } = _converse;
        log.debug(`Status changed to: ${CONNECTION_STATUS[status]}`);
        if (status === Strophe.Status.ATTACHFAIL) {
            this.setConnectionStatus(status);
        } else if (status === Strophe.Status.CONNECTED || status === Strophe.Status.ATTACHED) {
            this.setConnectionStatus(status);
            this.setDisconnectionCause();
            if (this.restored) {
                // No need to send an initial presence stanza when
                // we're restoring an existing session (e.g. via SMACKS resume).
                this.send_initial_presence = false;
            }
            // A retry of a connection that never came up is still its first connection.
            const reconnected = this.reconnecting && this.has_connected;
            this.has_connected = true;
            this.#retries = 0;
            this.#cancelScheduledReconnect();
            if (reconnected) {
                log.debug(status === Strophe.Status.CONNECTED ? 'Reconnected' : 'Reattached');
                this.onConnected(true);
            } else {
                log.debug(status === Strophe.Status.CONNECTED ? 'Connected' : 'Attached');
                this.onConnected();
            }
        } else if (status === Strophe.Status.DISCONNECTED) {
            this.setDisconnectionCause(status, condition);
            this.onDisconnected();
        } else if (status === Strophe.Status.BINDREQUIRED) {
            this.bind();
        } else if (status === Strophe.Status.ERROR) {
            this.setConnectionStatus(status, __('An error occurred while connecting to the chat server.'));
        } else if (status === Strophe.Status.CONNECTING) {
            this.setConnectionStatus(status);
        } else if (status === Strophe.Status.AUTHENTICATING) {
            this.setConnectionStatus(status);
        } else if (status === Strophe.Status.AUTHFAIL) {
            this.#credentials_rejected = isCredentialRejection(elem);
            if (!condition) {
                condition =
                    getAuthentication(_converse) === EXTERNAL
                        ? __('The XMPP server did not accept your certificate for this XMPP address.')
                        : __('Your XMPP address and/or password is incorrect. Please try again.');
            }
            this.setConnectionStatus(status, condition);
            this.setDisconnectionCause(status, condition, true);
            this.onDisconnected();
        } else if (status === Strophe.Status.CONNFAIL) {
            let feedback = condition;
            const no_certificate =
                condition === Strophe.ErrorCondition.NO_AUTH_MECH && getAuthentication(_converse) === EXTERNAL;
            if (condition === 'host-unknown' || condition == 'remote-connection-failed') {
                feedback = __(
                    'We could not connect to %1$s, is your XMPP address correct?',
                    Strophe.getDomainFromJid(this.jid),
                );
            } else if (condition === CONNECT_TIMEOUT) {
                feedback = __('The chat server did not answer in time');
            } else if (condition === 'policy-violation') {
                feedback = __('The XMPP server rejected the connection because of a policy violation');
            } else if (condition !== undefined && condition === Strophe?.ErrorCondition?.NO_AUTH_MECH) {
                feedback = no_certificate
                    ? __('The XMPP server did not offer to log you in with a certificate. Does your browser have one?')
                    : __('The XMPP server did not offer a supported authentication mechanism');
            }
            this.setConnectionStatus(status, feedback);
            // Overrides why an earlier connection dropped, since retrying won't bring the certificate back.
            this.setDisconnectionCause(status, condition, no_certificate, feedback);
            this.#switch_transport = true;
        } else if (status === Strophe.Status.DISCONNECTING) {
            this.setConnectionStatus(status);
            this.setDisconnectionCause(status, condition);
        }
    }

    /**
     * @param {string} type
     */
    isType(type) {
        if (type.toLowerCase() === 'websocket') {
            return this._proto instanceof Strophe.Websocket;
        } else if (type.toLowerCase() === 'bosh') {
            return Strophe.Bosh && this._proto instanceof Strophe.Bosh;
        }
    }

    hasResumed() {
        // Attaching takes over a session that is already running (a BOSH
        // session or one held by a shared worker).
        if (this.status === Strophe.Status.ATTACHED) return true;

        // Strophe knows whether its XEP-0198 engine resumed the session.
        return super.hasResumed();
    }
}

/**
 * The MockConnection class is used during testing, to mock an XMPP connection.
 */
export class MockConnection extends Connection {
    /**
     * @param {string} service - The BOSH or WebSocket service URL.
     * @param {import('strophe.js').ConnectionOptions} options - The configuration options
     */
    constructor(service, options) {
        super(service, {
            ...options,
            // Tests must not leak resumable XEP-0198 state into each other
            // via sessionStorage, so default to in-memory storage. A test
            // can still supply its own (pre-seeded) backend via
            // connection_options.streamManagement.storage.
            streamManagement: { storage: new MemoryStorageBackend(), ...options.streamManagement },
        });

        this.sent_stanzas = [];
        this.IQ_stanzas = [];
        this.IQ_ids = [];

        this.features = Strophe.xmlHtmlNode(
            '<stream:features xmlns:stream="http://etherx.jabber.org/streams" xmlns="jabber:client">' +
                '<ver xmlns="urn:xmpp:features:rosterver"/>' +
                '<csi xmlns="urn:xmpp:csi:0"/>' +
                '<this xmlns="http://jabber.org/protocol/caps" ver="UwBpfJpEt3IoLYfWma/o/p3FFRo=" hash="sha-1" node="http://prosody.im"/>' +
                '<bind xmlns="urn:ietf:params:xml:ns:xmpp-bind">' +
                '<required/>' +
                '</bind>' +
                `<sm xmlns='urn:xmpp:sm:3'/>` +
                '<session xmlns="urn:ietf:params:xml:ns:xmpp-session">' +
                '<optional/>' +
                '</session>' +
                '</stream:features>',
        ).firstElementChild;

        // @ts-expect-error Only the BOSH transport has _processRequest, but the mock stubs it out regardless
        this._proto._processRequest = () => {};
        // Record the unavailable presence that a graceful disconnect sends,
        // as a real transport would put it on the wire.
        this._proto._disconnect = (pres) => {
            if (pres) this.sent_stanzas.push(pres);
            this._onDisconnectTimeout();
        };
        this._proto._onDisconnectTimeout = () => {};

        // Drain the send queue synchronously into sent_stanzas: this
        // captures everything Strophe queues in wire order (stanzas as
        // well as the XEP-0198 nonzas that the SM engine pushes directly
        // onto _data).
        this._proto._send = () => {
            while (this._data.length) {
                const el = this._data.shift();
                if (typeof el !== 'string') this.sent_stanzas.push(el);
            }
        };
        this._proto._connect = () => {
            this.connected = true;
            this.mock = true;
            this.jid = 'romeo@montague.lit/orchard';
            // Feed the mock stream features through the same post-SASL
            // decision point the real connect flow uses. With Stream
            // Management enabled this is where Strophe chooses between
            // <resume/> and resource binding; without it, it proceeds
            // straight to binding (BINDREQUIRED, since Converse uses
            // explicitResourceBinding).
            this._onStreamFeaturesAfterSASL(this.features);
        };
    }

    /**
     * Strophe's `Connection._dataRecv` unwraps an injected request into its
     * stanza element via the transport's `_reqToData`, but only for BOSH; on
     * websocket it expects the element directly. Tests inject a Request-shaped
     * object on both transports (see `createRequest`), so unwrap it here for
     * the websocket case before Strophe processes it.
     * @param {any} req
     * @param {string} [raw]
     */
    _dataRecv(req, raw) {
        const elem = this._proto instanceof Strophe.Bosh ? req : (req?.getResponse?.() ?? req);
        return super._dataRecv(elem, raw);
    }

    /** @returns {InstanceType<typeof import('strophe.js').Strophe.SASLSHA256>} */
    // @ts-expect-error Overrides the _sasl_mechanism property with a getter
    get _sasl_mechanism() {
        return new Strophe.SASLSHA256();
    }

    _processRequest() {
        // Don't attempt to send out stanzas
    }

    sendIQ(iq, callback, errback, timeout) {
        iq = iq.tree?.() ?? iq;

        this.IQ_stanzas.push(iq);
        const id = super.sendIQ(iq, callback, errback, timeout);
        this.IQ_ids.push(id);
        return id;
    }

    send(stanza) {
        stanza = stanza.tree?.() ?? stanza;
        // No sent_stanzas.push here: the stanza lands there via the
        // _proto._send drain (see constructor), like all outbound traffic.
        return super.send(stanza);
    }

    async bind() {
        const { api } = _converse;
        await api.trigger('beforeResourceBinding', { 'synchronous': true });
        this.authenticated = true;
        // The real bind-result handler calls this before emitting
        // CONNECTED; with SM enabled it sends the native <enable/>.
        this._onSessionReady();
        this._changeConnectStatus(Strophe.Status.CONNECTED);
    }
}
