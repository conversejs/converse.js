/**
 * @typedef {import('./contacts').default} RosterContacts
 */
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import log from '@converse/log';
import { Model } from '@converse/skeletor';
import { RosterFilter } from '../../plugins/roster/filter.js';
import { initStorage } from '../../utils/storage.js';
import { isResumed, shouldClearCache } from '../../utils/session.js';
import { parsePresence } from './parsers.js';
import { parseErrorStanza } from '../../shared/parsers.js';
import { TimeoutError } from '../../shared/errors.js';

const { stx } = converse.env;

function initRoster() {
    // Initialize the collections that represent the roster contacts and groups
    const roster = new _converse.exports.RosterContacts();
    Object.assign(_converse, { roster }); // XXX Deprecated
    Object.assign(_converse.state, { roster });

    const bare_jid = _converse.session.get('bare_jid');
    let id = `converse.contacts-${bare_jid}`;
    initStorage(roster, id);

    const roster_filter = new RosterFilter();
    Object.assign(_converse, { roster_filter }); // XXX Deprecated
    Object.assign(_converse.state, { roster_filter });

    roster_filter.id = `_converse.rosterfilter-${bare_jid}`;
    initStorage(roster_filter, roster_filter.id);
    roster_filter.fetch();

    id = `converse-roster-model-${bare_jid}`;
    // With the id as an attribute, so that destroying it removes it from storage.
    roster.data = new Model({ id });
    initStorage(roster.data, id);
    roster.data.fetch();
    /**
     * Triggered once the `RosterContacts`
     * been created, but not yet populated with data.
     * This event is useful when you want to create views for these collections.
     * @event _converse#chatBoxMaximized
     * @example _converse.api.listen.on('rosterInitialized', () => { ... });
     * @example _converse.api.waitUntil('rosterInitialized').then(() => { ... });
     */
    api.trigger('rosterInitialized', roster);
}

/**
 * Loads the contacts an earlier session left in the cache, before connecting.
 *
 * `rosterContactsFetched` only fires if the roster was fetched from the server
 * before, so that an empty cache is an empty roster. Otherwise it fires once
 * connected.
 */
export async function loadCachedRoster() {
    initRoster();
    const roster = /** @type {RosterContacts} */ (_converse.state.roster);
    try {
        await roster.fetchCachedContacts();
    } catch (e) {
        log.error(e);
        // Read once connected instead.
        delete _converse.state.roster;
        Object.assign(_converse, { roster: undefined }); // XXX DEPRECATED
        return;
    }
    if (await isKnownOffline(roster)) api.trigger('rosterContactsFetched', roster);
}

/**
 * Whether the cached roster can be shown offline as it is, which
 * `loadCachedRoster` announces with `rosterContactsFetched`.
 * @param {RosterContacts} roster
 * @returns {Promise<boolean>}
 */
async function isKnownOffline(roster) {
    return roster.length > 0 || (await wasFetchedFromServer(roster));
}

/**
 * Whether the roster was fetched from the server before, which stores its
 * version (if only `null`) every time.
 * @param {RosterContacts} roster
 * @returns {Promise<boolean>}
 */
function wasFetchedFromServer(roster) {
    return new Promise((resolve) =>
        roster.data.fetch({
            success: (_model, resp) => resolve(resp !== null && resp !== undefined),
            error: () => resolve(false),
        }),
    );
}

/**
 * Fetch all the roster groups, and then the roster contacts.
 * Emit an event after fetching is done in each case.
 * @param {boolean} ignore_cache - If set to to true, the local cache
 *      will be ignored it's guaranteed that the XMPP server
 *      will be queried for the roster.
 * @param {boolean} [loaded] - Whether the roster was loaded from the cache
 *      before connecting, so that it's not read again.
 */
async function populateRoster(ignore_cache = false, loaded = false) {
    const connection = api.connection.get();
    if (ignore_cache) {
        connection.send_initial_presence = true;
    }
    const roster = /** @type {RosterContacts} */ (_converse.state.roster);
    const session = _converse.session;
    // Loading it from the cache before connecting may have announced it already.
    const announced = loaded && _converse.promises['rosterContactsFetched'].isResolved;
    try {
        await roster.fetchRosterContacts(!loaded);
    } catch (reason) {
        log.error(reason);
    } finally {
        // Consumers can use whatever contacts are available if the fetch failed.
        if (!announced && session === _converse.session) api.trigger('rosterContactsFetched', roster);
        if (connection.send_initial_presence) {
            api.user.presence.send();
            // The profile may already be gone if the session was cleared while
            // the roster fetch was still in flight (e.g. during reconnection).
            _converse.state.profile?.save({ presence: 'online' });
        }
    }
}

let presence_ref;

/** Settles once the presences have been set offline for a new stream. */
let presences_reset = Promise.resolve();

/**
 * Registered as soon as we're connected, so that no presence is dropped while
 * the cached presences are read, or while they're reset on reconnecting.
 */
export function registerPresenceHandler() {
    unregisterPresenceHandler();
    const connection = api.connection.get();
    presence_ref = connection.addHandler(
        /** @param {Element} presence */
        async (presence) => {
            await api.waitUntil('presencesInitialized');
            await presences_reset;
            const attrs = await parsePresence(presence);

            const roster = /** @type {RosterContacts} */ (_converse.state.roster);
            roster.presenceHandler(attrs);
            return true;
        },
        null,
        'presence',
        null,
    );
}

export function unregisterPresenceHandler() {
    if (presence_ref) {
        const connection = api.connection.get();
        connection.deleteHandler(presence_ref);
        presence_ref = null;
    }
}

async function clearPresences() {
    await _converse.state.presences?.clearStore();
}

/**
 * Sets every presence offline, keeping them in their collection, since
 * contacts and chats hold on to theirs.
 */
async function resetPresences() {
    const presences = _converse.state.presences?.models ?? [];
    const results = await Promise.allSettled(presences.map((p) => p.reset()));
    for (const result of results) {
        if (result.status === 'rejected') log.error(result.reason);
    }
}

/**
 * Roster specific event handler for the clearSession event
 */
export async function onClearSession() {
    await clearPresences();
    if (shouldClearCache(_converse)) {
        const roster = /** @type {RosterContacts} */ (_converse.state.roster);
        if (roster) {
            roster.data?.destroy();
            await roster.clearStore();
            delete _converse.state.roster;
            Object.assign(_converse, { roster: undefined }); // XXX DEPRECATED
        }
    }
}

/**
 * Roster specific event handler for the presencesInitialized event
 * @param {Boolean} reconnecting
 */
export function onPresencesInitialized(reconnecting) {
    if (reconnecting) {
        /**
         * Similar to `rosterInitialized`, but instead pertaining to reconnection.
         * This event indicates that the roster and its groups are now again
         * available after Converse.js has reconnected.
         * @event _converse#rosterReadyAfterReconnection
         * @example _converse.api.listen.on('rosterReadyAfterReconnection', () => { ... });
         */
        api.trigger('rosterReadyAfterReconnection');
    }
    // A resumed session loaded its roster before connecting.
    const loaded = isResumed(_converse) && !!_converse.state.roster;
    if (!reconnecting && !loaded) initRoster();

    const roster = /** @type {RosterContacts} */ (_converse.state.roster);
    roster.onConnected();
    populateRoster(!api.connection.get().restored, loaded);
}

/**
 * Roster specific event handler for the statusInitialized event
 * @param { Boolean } reconnecting
 */
export async function onStatusInitialized(reconnecting) {
    const session = _converse.session;
    if (reconnecting) {
        // When reconnecting and not resuming a previous session,
        // we clear all cached presence data, since it might be stale
        // and we'll receive new presence updates
        if (!api.connection.get().hasResumed()) {
            presences_reset = resetPresences();
            await presences_reset;
        }
    } else {
        const presences = new _converse.exports.Presences();
        Object.assign(_converse.state, { presences });
        // Contacts and chats take their presence from the collection once
        // it's announced. The cache read would remove those it doesn't hold.
        await presences.initialized;
    }
    if (session !== _converse.session) return;
    /**
     * Triggered once the _converse.Presences collection has been
     * initialized and its cached data fetched.
     * Returns a boolean indicating whether this event has fired due to
     * Converse having reconnected.
     * @event _converse#presencesInitialized
     * @type {boolean}
     * @example _converse.api.listen.on('presencesInitialized', (reconnecting) => { ... });
     */
    api.trigger('presencesInitialized', reconnecting);
}

/**
 * Roster specific handler for the rosterContactsFetched promise
 */
export function onRosterContactsFetched() {
    const roster = /** @type {RosterContacts} */ (_converse.state.roster);
    roster.on('add', (contact) => {
        // When a new contact is added, check if we already have a
        // chatbox open for it, and if so attach it to the chatbox.
        const chatbox = _converse.state.chatboxes.findWhere({ jid: contact.get('jid') });
        chatbox?.setModelContact(contact.get('jid'));
    });
}

/**
 * Reject or cancel another user's subscription to our presence updates.
 * @function rejectPresenceSubscription
 * @param {String} jid - The Jabber ID of the user whose subscription is being canceled
 * @param {String} [message] - An optional message to the user
 */
export function rejectPresenceSubscription(jid, message) {
    const pres = stx`
        <presence to="${jid}" type="unsubscribed" xmlns="jabber:client">
            ${message ? stx`<status>${message}</status>` : ''}
        </presence>`;
    api.send(pres);
}

/**
 * @param {import('./contact.js').default} contact
 * @return {boolean}
 */
export function isUnsavedContact(contact) {
    const is_self = _converse.session.get('bare_jid') === contact.get('jid');
    return !is_self && !contact.get('subscription');
}

/**
 * What a rejected roster IQ was rejected with, as an Error whose message is
 * the server's error condition, such as `item-not-found`.
 * @param {unknown} e - The error stanza, an Error, or null if the server
 *  didn't answer in time
 * @returns {Promise<Error>}
 */
export async function toRosterError(e) {
    if (e === null) return new TimeoutError('The server did not answer in time');
    return (await parseErrorStanza(/** @type {Element|Error} */ (e))) ?? new Error('The server answered with an error');
}
