import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import log from '@converse/log';
import { MUC_ROLE_WEIGHTS } from './constants.js';
import { safeSave } from '../../utils/init.js';
import { CHATROOMS_TYPE } from '../../shared/constants.js';
import { addUnloadListener, isAppHidden } from '../../utils/environment.js';
import { TimeoutError } from '../../shared/errors.js';
import { askUser } from '../../shared/prompts.js';
import { isArchived, parseErrorStanza } from '../../shared/parsers.js';
import { waitAtMost } from '../../utils/promise.js';
import { isBlocked } from '../blocklist/utils.js';
import { parseInvitation } from './parsers.js';

const { Strophe, sizzle, u } = converse.env;

// How long an invitation waits for the blocklist, in milliseconds. It may never load, such as when the
// server doesn't answer. Better to then let through someone who's blocked than to lose an invitation.
const BLOCKLIST_TIMEOUT = 10000;

/**
 * What a request to a groupchat was turned down with, as an error: a
 * {@link StanzaError}, a {@link TimeoutError} if nothing answered, or the
 * error {@link api.sendIQ} threw.
 * @param {unknown} reason - What {@link api.sendIQ} rejected with
 * @param {string} jid - Whom we asked
 * @returns {Promise<Error>}
 */
export async function toRequestError(reason, jid) {
    // It's null if nothing answered in time.
    const error = await parseErrorStanza(/** @type {Element|Error|null} */ (reason));
    return error ?? new TimeoutError(`${jid} didn't answer`);
}

/**
 * Sends an IQ to a groupchat, or its service, and throws what it was turned
 * down with as an error: a {@link StanzaError}, a {@link TimeoutError} if
 * nothing answered, or the error {@link api.sendIQ} threw, such as one for
 * being offline.
 * @param {import('strophe.js').Builder} iq
 * @returns {Promise<Element>} The result
 */
export async function sendRoomIQ(iq) {
    try {
        return await api.sendIQ(iq);
    } catch (e) {
        throw await toRequestError(e, iq.tree().getAttribute('to'));
    }
}

/**
 * @returns {Promise<string|undefined>}
 */
export async function getDefaultMUCService() {
    let muc_service = api.settings.get('muc_domain') || _converse.session.get('default_muc_service');
    if (!muc_service) {
        const domain = _converse.session.get('domain');
        const items = await api.disco.entities.items(domain);
        for (const item of items) {
            if (await api.disco.features.has(Strophe.NS.MUC, item.get('jid'))) {
                muc_service = item.get('jid');
                _converse.session.save({ default_muc_service: muc_service });
                break;
            }
        }
    }
    return muc_service;
}

/**
 * @param {import('@converse/skeletor').Model} model
 */
export function isChatRoom(model) {
    return model?.get('type') === 'chatroom';
}

export function shouldCreateGroupchatMessage(attrs) {
    return attrs.nick && (u.shouldCreateMessage(attrs) || attrs.is_tombstone);
}

/**
 * Hook handler for the `getDuplicateMessageQueries` hook.
 *
 * Adds a query object to match MEP (MUC Extended Presence) activity messages
 * by their `msgid`. MEP messages carry an `activities` array and are stored
 * with `type: 'mep'`; the standard stanza_id / origin_id queries in
 * {@link getDuplicateMessage} do not cover this case, so we contribute the
 * extra query here rather than overriding `getDuplicateMessage` in the MUC
 * model.
 *
 * @param {import('../../shared/types').ChatBoxOrMUC} _
 * @param {object[]} queries
 * @param {Record<string, any>} attrs
 * @returns {object[]}
 */
export function getMUCDuplicateMessageQueries(_, queries, attrs) {
    if (attrs.activities?.length) {
        return [...queries, { type: 'mep', msgid: attrs.msgid }];
    }
    return queries;
}

/**
 * @param {import('./occupant').default} occupant1
 * @param {import('./occupant').default} occupant2
 */
export function occupantsComparator(occupant1, occupant2) {
    const role1 = occupant1.get('role') || 'none';
    const role2 = occupant2.get('role') || 'none';
    if (MUC_ROLE_WEIGHTS[role1] === MUC_ROLE_WEIGHTS[role2]) {
        const nick1 = occupant1.getDisplayName().toLowerCase();
        const nick2 = occupant2.getDisplayName().toLowerCase();
        return nick1 < nick2 ? -1 : nick1 > nick2 ? 1 : 0;
    } else {
        return MUC_ROLE_WEIGHTS[role1] < MUC_ROLE_WEIGHTS[role2] ? -1 : 1;
    }
}

/**
 * Announces and handles each invitation to a groupchat that arrives, direct or
 * mediated. One from the archive isn't news, so it's handled but not announced,
 * and only if it has the direct form.
 */
export function registerInvitationHandler() {
    api.connection.get().addHandler(
        /** @param {Element} message */
        (message) => {
            if (isArchived(message)) {
                if (sizzle('x[xmlns="jabber:x:conference"]', message).length) {
                    _converse.exports.onMUCInvitation(message).catch((e) => log.error(e));
                }
                return true;
            }

            const invitation = parseInvitation(message);
            if (invitation) receiveInvitation(invitation).catch((e) => log.error(e));
            return true;
        },
        null,
        'message',
    );
}

/**
 * @param {import('./types').MUCInvitation} invitation
 * @returns {Promise<void>} Resolves once it's announced, without waiting for the user's answer
 */
async function receiveInvitation(invitation) {
    if (await shouldIgnoreInvitation(invitation)) return;

    /**
     * Triggered when someone has invited us to a groupchat, directly
     * (XEP-0249) or through the groupchat (XEP-0045).
     * @event _converse#roomInviteReceived
     * @type {import('./types').MUCInvitation}
     * @example _converse.api.listen.on('roomInviteReceived', ({ jid, from }) => { ... });
     */
    api.trigger('roomInviteReceived', invitation);
    handleInvitation(invitation).catch((e) => log.error(e));
}

/**
 * Whether to ignore an invitation, as a groupchat passes it on from someone
 * we've blocked. Servers stop their direct ones, but not all of them look at
 * who a groupchat says it's from. Prosody does, ejabberd doesn't.
 * @param {import('./types').MUCInvitation} invitation
 * @returns {Promise<boolean>} True also if the session ended before we could tell
 */
async function shouldIgnoreInvitation({ jid, from, mediated }) {
    if (!mediated || !from) return false;

    // Not waiting once it's loaded keeps invitations in the order they arrived in.
    if (!_converse.promises.blocklistInitialized?.isResolved) {
        const session = _converse.session;
        await waitAtMost(api.blocklist?.get(), BLOCKLIST_TIMEOUT);
        // It isn't meant for the account that may have logged in since.
        if (session !== _converse.session) return true;
    }
    const is_blocked = isBlocked(from);
    if (is_blocked) log.info(`Ignoring an invitation to ${jid} from someone who is blocked`);
    return is_blocked;
}

/**
 * Hook handler for the `beforeChatMessageParsed` hook.
 *
 * An invitation sent through a groupchat is handled by
 * {@link registerInvitationHandler}. Its body is only for clients that don't
 * support those, so it's no chat message from the groupchat.
 * @param {Element} stanza
 * @param {{ handled: boolean }} data
 */
export function claimMediatedInvitation(stanza, data) {
    return parseInvitation(stanza)?.mediated ? { ...data, handled: true } : data;
}

export function disconnectChatRooms() {
    /* When disconnecting, mark all groupchats as
     * disconnected, so that they will be properly entered again
     * when fetched from session storage. Those loaded as closed
     * have no session.
     */
    return _converse.state.chatboxes
        .filter((m) => m.get('type') === CHATROOMS_TYPE)
        .forEach((m) => m.session?.save({ 'connection_status': converse.ROOMSTATUS.DISCONNECTED }));
}

let keep_entered_timer;

/**
 * Checks every so often that we're still in the MUCs we've entered, if
 * `muc_ping_interval` is set.
 */
export function startKeepingEntered() {
    stopKeepingEntered();
    const interval = api.settings.get('muc_ping_interval');
    if (!(interval > 0)) return;

    // Caught, as an unhandled rejection would end a Node.js process.
    keep_entered_timer = setInterval(
        () => keepRoomsEntered().catch((e) => log.error(e)),
        Math.min(interval, 60) * 1000,
    );
    // Mustn't keep Node.js running.
    keep_entered_timer.unref?.();
}

export function stopKeepingEntered() {
    clearInterval(keep_entered_timer);
}

async function keepRoomsEntered() {
    if (!api.connection.authenticated()) return;

    const silence = api.settings.get('muc_ping_interval') * 1000;
    const rooms = /** @type {import('./muc.js').default[]} */ (await api.rooms.get());
    rooms.filter((room) => room.session).forEach((room) => room.keepEntered(silence).catch((e) => log.error(e)));
}

export async function onWindowStateChanged() {
    if (!isAppHidden() && api.connection.authenticated()) {
        const rooms = await api.rooms.get();
        rooms.forEach((room) => room.rejoinIfNecessary());
    }
}

/**
 * Opens a groupchat, making sure that certain attributes
 * are correct, for example that the "type" is set to
 * "chatroom".
 * @param {string} jid
 * @param {Record<string, any>} settings
 */
export async function openChatRoom(jid, settings) {
    settings.type = CHATROOMS_TYPE;
    settings.id = jid;
    const chatbox = await api.rooms.get(jid, settings, true);
    chatbox?.maybeShow(true);
    return chatbox;
}

/**
 * An invitation to join a groupchat has been received
 * See XEP-0249: Direct MUC invitations.
 * @method _converse.ChatRoom#onMUCInvitation
 * @param {Element} message - The message stanza containing the invitation.
 */
export async function onMUCInvitation(message) {
    const invitation = parseInvitation(message);
    if (invitation && !(await shouldIgnoreInvitation(invitation))) await handleInvitation(invitation);
}

/**
 * Joins the groupchat we're invited to, if the user (or a setting) agrees.
 * @param {import('./types').MUCInvitation} invitation
 */
async function handleInvitation({ jid, from, mediated, reason, password }) {
    if (await api.rooms.get(jid)) return;

    if (api.settings.get('auto_join_on_invite')) {
        await joinInvited(jid, password);
        return;
    }
    // Who a mediated one is from is only the groupchat's word.
    const sender = (mediated ? null : from) ?? jid;
    await askUser({
        from: sender,
        ask: () => confirmInvitation({ jid, from, mediated, reason }, sender),
        onAccepted: () => joinInvited(jid, password),
    });
}

/**
 * @param {string} jid
 * @param {string|null} password
 */
async function joinInvited(jid, password) {
    const chatroom = await openChatRoom(jid, { password });
    if (chatroom.session.get('connection_status') === converse.ROOMSTATUS.DISCONNECTED) {
        _converse.state.chatboxes.get(jid).rejoin();
    }
}

/**
 * @param {Omit<import('./types').MUCInvitation, 'password'>} invitation
 * @param {string} sender - The bare JID it came from, as vouched for by the server
 * @returns {Promise<boolean>}
 */
async function confirmInvitation({ jid, from, mediated, reason }, sender) {
    // Joined, or the sender was blocked, while this one waited for its turn.
    if ((await api.rooms.get(jid)) || isBlocked(sender) || (from && isBlocked(from))) return false;

    // Invite request might come from someone not your roster list
    const contact = (from && _converse.state.roster.get(from)?.getDisplayName()) ?? from;

    /**
     * *Hook* which is used to gather confirmation whether a MUC invitation,
     * direct or mediated, should be accepted or not. The `contact` is null
     * if the groupchat doesn't reveal who sent it. If `mediated` is true, we
     * only have the groupchat's word for who the `contact` is. The `sender`
     * is the bare JID that the invitation really came from, which is then the
     * groupchat's.
     *
     * It's meant for consumers of `@converse/headless` to subscribe to
     * this hook and then ask the user to confirm.
     *
     * @event _converse#confirmMUCInvitation
     */
    return await api.hook('confirmMUCInvitation', { contact, reason, jid, mediated, sender }, false);
}

export function getDefaultMUCNickname() {
    // XXX: if anything changes here, update the docs for the
    // locked_muc_nickname setting.
    const { profile } = _converse.state;
    if (!profile) {
        log.error('Called getDefaultMUCNickname before statusInitialized has been fired.');
        return '';
    }
    const nick = profile.getNickname();
    if (nick) {
        return nick;
    } else if (api.settings.get('muc_nickname_from_jid')) {
        const bare_jid = _converse.session.get('bare_jid');
        return Strophe.unescapeNode(Strophe.getNodeFromJid(bare_jid));
    }
}

/**
 * Determines info message visibility based on
 * muc_show_info_messages configuration setting
 * @param {import('./types').MUCStatusCode} code
 * @memberOf _converse
 */
export function isInfoVisible(code) {
    const info_messages = api.settings.get('muc_show_info_messages');
    if (info_messages.includes(code)) {
        return true;
    }
    return false;
}

/**
 * Automatically join groupchats, based on the
 * "auto_join_rooms" configuration setting, which is an array
 * of strings (groupchat JIDs) or objects (with groupchat JID and other settings).
 */
export async function autoJoinRooms() {
    await Promise.all(
        api.settings.get('auto_join_rooms').map((muc) => {
            if (typeof muc === 'string') {
                if (_converse.state.chatboxes.where({ 'jid': muc }).length) {
                    return Promise.resolve();
                }
                return api.rooms.open(muc);
            } else if (muc instanceof Object) {
                return api.rooms.open(muc.jid, { ...muc });
            } else {
                log.error('Invalid muc criteria specified for "auto_join_rooms"');
                return Promise.resolve();
            }
        }),
    );
    /**
     * Triggered once any rooms that have been configured to be automatically joined,
     * specified via the _`auto_join_rooms` setting, have been entered.
     * @event _converse#roomsAutoJoined
     * @example _converse.api.listen.on('roomsAutoJoined', () => { ... });
     * @example _converse.api.waitUntil('roomsAutoJoined').then(() => { ... });
     */
    api.trigger('roomsAutoJoined');
}

export function onAddClientFeatures() {
    api.disco.own.features.add(Strophe.NS.MUC);

    if (api.settings.get('allow_muc_invitations')) {
        api.disco.own.features.add('jabber:x:conference'); // Invites
    }
}

export function onBeforeTearDown() {
    _converse.state.chatboxes
        .where({ 'type': CHATROOMS_TYPE })
        // A MUC loaded as closed has no session, and one loaded while there
        // was no connection is still waiting to be entered.
        .filter((muc) => muc.session && muc.session.get('connection_status') !== converse.ROOMSTATUS.OFFLINE)
        .forEach((muc) =>
            safeSave(muc.session, {
                connection_status: converse.ROOMSTATUS.DISCONNECTED,
                // So that a resumed stream finds us still in it, also after a
                // reconnection that took more than one attempt.
                was_entered:
                    muc.session.get('connection_status') === converse.ROOMSTATUS.ENTERED ||
                    (muc.session.get('connection_status') === converse.ROOMSTATUS.DISCONNECTED &&
                        !!muc.session.get('was_entered')),
            }),
        );
}

/**
 * Enters the MUCs that were loaded while there was no connection yet, for
 * example from the cache of a resumed session, including those still being
 * initialized.
 */
export function enterOfflineRooms() {
    _converse.state.chatboxes
        .where({ 'type': CHATROOMS_TYPE })
        .forEach((muc) => muc.enterIfOffline().catch(/** @param {Error} e */ (e) => log.error(e)));
}

/**
 * @param {Element} stanza
 * @param {import('../roster/types').PresenceAttributes} attrs
 * @returns {import('../roster/types').PresenceAttributes}
 */
export function onParsePresence(stanza, attrs) {
    return {
        ...attrs,
        is_muc: !!sizzle(`x[xmlns="${Strophe.NS.MUC}"]`, stanza).length,
    };
}

export function onStatusInitialized() {
    addUnloadListener(() => {
        const using_websocket = api.connection.isType('websocket');
        if (using_websocket && !api.connection.get()?.sm?.state.id) {
            // For non-SMACKS websocket connections, or non-resumeable
            // connections, we disconnect all chatrooms when the page unloads.
            // See issue #1111
            disconnectChatRooms();
        }
    });
}

export function onBeforeResourceBinding() {
    api.connection.get().addHandler(
        /** @param {Element} stanza */
        (stanza) => {
            const muc_jid = Strophe.getBareJidFromJid(stanza.getAttribute('from'));
            if (!_converse.state.chatboxes.get(muc_jid)) {
                api.waitUntil('chatBoxesFetched').then(async () => {
                    const muc = _converse.state.chatboxes.get(muc_jid);
                    if (muc) {
                        await muc.initialized;
                        muc.message_handler.run(stanza);
                    }
                });
            }
            return true;
        },
        null,
        'message',
        'groupchat',
    );
}
