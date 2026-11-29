/**
 * @typedef {import('./muc.js').default} MUC
 */
import _converse from '../../shared/_converse.js';
import chatboxes from '../../plugins/chatboxes/api.js';
import sizzle from '#sizzle';
import log from '@converse/log';
import promise_api from '../../shared/api/promise.js';
import { CHATROOMS_TYPE } from '../../shared/constants.js';
import { Strophe } from 'strophe.js';
import { getJIDFromURI } from '../../utils/jid.js';
import u from '../../utils/index.js';
import { settings_api as settings } from '../../shared/settings/api.js';

const { waitUntil } = promise_api;

/** How many rooms to ask a MUC service for at a time, when it pages its list. */
const DISCOVER_PAGE_SIZE = 100;

/** An upper bound on the pages asked for, so that a misbehaving service can't keep a request going forever. */
const DISCOVER_MAX_PAGES = 100;

/**
 * The "rooms" namespace groups methods relevant to chatrooms
 * (aka groupchats).
 *
 * @namespace api.rooms
 * @memberOf api
 */
const rooms = {
    /**
     * Creates a new MUC chatroom (aka groupchat)
     *
     * Similar to {@link api.rooms.open}, but creates
     * the chatroom in the background (i.e. doesn't cause a view to open).
     *
     * @method api.rooms.create
     * @param {(string[]|string)} jids The JID or array of
     *     JIDs of the chatroom(s) to create
     * @param {Record<string, any>} [attrs] attrs The room attributes
     * @returns {Promise<MUC[]|MUC>} Promise which resolves with the Model representing the chat.
     */
    create(jids, attrs = {}) {
        attrs = typeof attrs === 'string' ? { 'nick': attrs } : attrs || {};
        if (!attrs.nick && settings.get('muc_nickname_from_jid')) {
            const bare_jid = _converse.session.get('bare_jid');
            attrs.nick = Strophe.getNodeFromJid(bare_jid);
        }
        if (jids === undefined) {
            throw new TypeError('rooms.create: You need to provide at least one JID');
        } else if (typeof jids === 'string') {
            return rooms.get(getJIDFromURI(jids), attrs, true);
        }
        return Promise.all(jids.map((jid) => /** @type {Promise<MUC>} */ (rooms.get(getJIDFromURI(jid), attrs, true))));
    },

    /**
     * Opens a MUC chatroom (aka groupchat)
     *
     * Similar to {@link api.chats.open}, but for groupchats.
     *
     * @method api.rooms.open
     * @param {string|string[]} jids The room JID or JIDs (if not specified, all
     *     currently open rooms will be returned).
     * @param {object} attrs A map  containing any extra room attributes.
     * @param {string} [attrs.nick] The current user's nickname for the MUC
     * @param {boolean} [attrs.hidden]
     * @param {boolean} [attrs.auto_configure] A boolean, indicating
     *     whether the room should be configured automatically or not.
     *     If set to `true`, then it makes sense to pass in configuration settings.
     * @param {object} [attrs.roomconfig] A map of configuration settings to be used when the room gets
     *     configured automatically. Currently it doesn't make sense to specify
     *     `roomconfig` values if `auto_configure` is set to `false`.
     *     For a list of configuration values that can be passed in, refer to these values
     *     in the [XEP-0045 MUC specification](https://xmpp.org/extensions/xep-0045.html#registrar-formtype-owner).
     *     The values should be named without the `muc#roomconfig_` prefix.
     *     They're checked against the room's configuration form, as by {@link api.rooms.config.set}:
     *     if the server lacks a setting, or doesn't take a value, nothing is set, and the
     *     configuration form is shown instead.
     * @param {boolean} [attrs.minimized] A boolean, indicating whether the room should be opened minimized or not.
     * @param {boolean} [force=false] - By default, a minimized
     *   room won't be maximized (in `overlayed` view mode) and in
     *   `fullscreen` view mode a newly opened room won't replace
     *   another chat already in the foreground.
     *   Set `force` to `true` if you want to force the room to be
     *   maximized or shown.
     * @returns {Promise<MUC[]|MUC>} Promise which resolves with the Model representing the chat.
     *
     * @example
     * api.rooms.open('group@muc.example.com')
     *
     * @example
     * // To return an array of rooms, provide an array of room JIDs:
     * api.rooms.open(['group1@muc.example.com', 'group2@muc.example.com'])
     *
     * @example
     * // To setup a custom nickname when joining the room, provide the optional nick argument:
     * api.rooms.open('group@muc.example.com', {'nick': 'mycustomnick'})
     *
     * @example
     * // For example, opening a room with a specific default configuration:
     * api.rooms.open(
     *     'myroom@conference.example.org',
     *     { 'nick': 'coolguy69',
     *       'auto_configure': true,
     *       'roomconfig': {
     *           'changesubject': false,
     *           'membersonly': true,
     *           'persistentroom': true,
     *           'publicroom': true,
     *           'roomdesc': 'Comfy room for hanging out',
     *           'whois': 'anyone'
     *       }
     *     }
     * );
     */
    async open(jids, attrs = {}, force = false) {
        await waitUntil('chatBoxesFetched');
        if (jids === undefined) {
            const err_msg = 'rooms.open: You need to provide at least one JID';
            log.error(err_msg);
            throw new TypeError(err_msg);
        } else if (typeof jids === 'string') {
            const room = /** @type {MUC} */ (await rooms.get(jids, attrs, true));
            if (!attrs.hidden) room?.maybeShow(force);
            return room;
        } else {
            const mucs = await Promise.all(
                jids.map(async (jid) => /** @type {MUC} */ (await rooms.get(jid, attrs, true))),
            );
            if (!attrs.hidden) mucs.forEach((r) => r.maybeShow(force));
            return mucs;
        }
    },

    /**
     * Fetches the object representing a MUC chatroom (aka groupchat)
     *
     * @method api.rooms.get
     * @param {string|string[]} [jids] The room JID (if not specified, all rooms will be returned).
     * @param {object} [attrs] A map containing any extra room attributes
     *  to be set if `create` is set to `true`
     * @param {string} [attrs.nick] Specify the nickname
     * @param {string} [attrs.password ] Specify a password if needed to enter a new room
     * @param {boolean} create A boolean indicating whether the room should be created
     *     if not found (default: `false`)
     * @returns {Promise<MUC[]|MUC>}
     * @example
     * api.waitUntil('roomsAutoJoined').then(() => {
     *     const create_if_not_found = true;
     *     api.rooms.get(
     *         'group@muc.example.com',
     *         {'nick': 'dread-pirate-roberts', 'password': 'secret'},
     *         create_if_not_found
     *     )
     * });
     */
    async get(jids, attrs = {}, create = false) {
        await waitUntil('chatBoxesFetched');

        /** @param {string} jid */
        async function _get(jid) {
            jid = getJIDFromURI(jid);
            let model = await chatboxes.get(jid);
            if (!model && create) {
                // The registered class, as for a restored room, so that a plugin's subclass is used for both.
                model = await chatboxes.create(jid, attrs, chatboxes.registry.get(CHATROOMS_TYPE));
            } else {
                model = model && model.get('type') === CHATROOMS_TYPE ? model : null;
                if (model && Object.keys(attrs).length) {
                    model.save(attrs);
                }
            }
            return model;
        }
        if (jids === undefined) {
            const chats = await chatboxes.get();
            return chats?.filter((c) => c.get('type') === CHATROOMS_TYPE) ?? [];
        } else if (typeof jids === 'string') {
            return _get(jids);
        }
        return Promise.all(jids.map((jid) => _get(jid)));
    },

    /**
     * Lists the rooms that a MUC service hosts, by asking it for its items
     * (XEP-0030). This only lists them: joining is a separate step.
     *
     * A service that pages its list (XEP-0059) is asked for each page in turn,
     * so that the list is the whole of it, and not only the first page.
     *
     * @method api.rooms.discover
     * @param {string} service - The JID of the MUC service, e.g. "conference.example.org"
     * @param {Object} [options]
     * @param {number} [options.timeout] - How long to wait for the service to answer
     * @returns {Promise<{jid: string, name: string|null}[]>} The rooms, in the order the service gave them
     *
     * @example
     * const rooms = await api.rooms.discover('conference.example.org');
     */
    async discover(service, options) {
        const rooms = [];
        let after;
        for (let page = 0; page < DISCOVER_MAX_PAGES; page++) {
            const rsm = { max: DISCOVER_PAGE_SIZE, after };
            const stanza = await _converse.api.disco.items(service, null, { ...options, rsm });
            const query = `query[xmlns="${Strophe.NS.DISCO_ITEMS}"]`;
            const items = sizzle(`${query} > item`, stanza);
            rooms.push(
                ...items
                    .filter((item) => !item.getAttribute('node'))
                    .map((item) => ({ jid: item.getAttribute('jid'), name: item.getAttribute('name') || null })),
            );

            // A service that doesn't page its list answers without a <set>, with all of it.
            // The <count> may be approximate, so the list ends with an empty page instead.
            const last = sizzle(`${query} > set[xmlns="${Strophe.NS.RSM}"] > last`, stanza).pop()?.textContent;
            if (!items.length || !last || last === after) return rooms;

            after = last;
        }
        log.warn(`api.rooms.discover: stopped after ${DISCOVER_MAX_PAGES} pages of rooms from ${service}`);
        return rooms;
    },

    /**
     * Fetches the details of a groupchat, such as its description, number of
     * occupants and features, by asking it for its disco#info (XEP-0045 §6.4).
     * The groupchat doesn't need to be joined or open.
     *
     * @method api.rooms.info
     * @param {string} jid - The JID of the groupchat
     * @returns {Promise<import('./types').MUCRoomInfo>}
     *
     * @example
     * const info = await api.rooms.info('balcony@conference.example.org');
     * if (info.membersonly) { ... }
     */
    async info(jid) {
        const stanza = await _converse.api.disco.info(jid, null);
        // Through `u.muc`, since importing ./parsers.js here would be a circular import
        return u.muc.parseRoomInfo(stanza);
    },
};

const rooms_api = { rooms };

export default rooms_api;
