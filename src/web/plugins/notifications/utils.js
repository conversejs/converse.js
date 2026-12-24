/**
 * @typedef {import('@converse/headless').MUCMessageAttributes} MUCMessageAttributes
 * @typedef {import('@converse/headless').RosterContact} RosterContact
 * @typedef {import('@converse/headless').PubSubMessage} PubSubMessage
 * @typedef {{ feedJid: string, node: string, itemId: string }} PostRef
 * @typedef {{ type: 'comment'|'like', post?: PubSubMessage, comment: PubSubMessage, ref: PostRef }} MicroblogNotificationData
 */
import Favico from 'favico.js-slevomat';
import { __, i18n } from 'i18n';
import { _converse, api, converse, log } from '@converse/headless';

const { Strophe, u } = converse.env;
const { isEmptyMessage, isTestEnv } = u;
const supports_html5_notification = 'Notification' in window;

converse.env.Favico = Favico;

/** @type {Favico} */
let favicon;

/**
 * @param {import('@converse/headless').ChatBoxBase} [chatbox] - The chat the message was received in
 * @returns {boolean}
 */
export function isMessageToHiddenChat(chatbox) {
    return (chatbox?.isHidden() ?? false) || document.hidden;
}

export function areDesktopNotificationsEnabled() {
    return (
        isTestEnv() ||
        (supports_html5_notification &&
            api.settings.get('show_desktop_notifications') &&
            Notification.permission === 'granted')
    );
}

/**
 * @typedef {Navigator & {clearAppBadge: Function, setAppBadge: Function} } navigator
 */

export function clearFavicon() {
    favicon?.badge(0);
    favicon = null;
    /** @type navigator */ (navigator)
        .clearAppBadge?.()
        .catch((e) => log.error('Could not clear unread count in app badge ' + e));
}

export function updateUnreadFavicon() {
    if (api.settings.get('show_tab_notifications')) {
        favicon = favicon ?? new converse.env.Favico({ type: 'circle', animation: 'pop' });
        const chats = _converse.state.chatboxes.models;
        const num_unread = chats.reduce((/** @type {number} */ acc, chat) => acc + (chat.get('num_unread') || 0), 0);
        favicon.badge(num_unread);
        /** @type navigator */ (navigator)
            .setAppBadge?.(num_unread)
            .catch((e) => log.error('Could set unread count in app badge - ' + e));
    }
}

/**
 * @param {Array<Object>} references - A list of objects representing XEP-0372 references
 * @param {string} muc_jid
 * @param {string} nick
 */
function isReferenced(references, muc_jid, nick) {
    const bare_jid = _converse.session.get('bare_jid');
    const check = /** @param {{uri: string}} r */ (r) =>
        [bare_jid, `${muc_jid}/${nick}`].includes(r.uri.replace(/^xmpp:/, ''));
    return references.reduce((acc, r) => acc || (r.uri && check(r)), false);
}

/**
 * Is this a group message for which we should notify the user?
 * @param {MUCMessageAttributes} attrs
 */
export async function shouldNotifyOfGroupMessage(attrs) {
    if (!attrs?.body && !attrs?.message) {
        // attrs.message is used by XEP-0316 MEP messages
        return false;
    }
    const jid = attrs.from;
    const muc_jid = attrs.from_muc;
    const notify_all = api.settings.get('notify_all_room_messages');
    const room = _converse.state.chatboxes.get(muc_jid);
    if (!room) {
        return false;
    }
    const resource = Strophe.getResourceFromJid(jid);
    const sender = (resource && Strophe.unescapeNode(resource)) || '';
    let is_mentioned = false;
    const nick = room.get('nick');

    if (api.settings.get('notify_nicknames_without_references')) {
        is_mentioned = room.isOwnNicknameInText(attrs.body);
    }

    const is_not_mine = sender !== nick;
    const should_notify_user =
        notify_all === true ||
        (Array.isArray(notify_all) && notify_all.includes(muc_jid)) ||
        isReferenced(attrs.references, muc_jid, nick) ||
        is_mentioned;

    if (is_not_mine && !!should_notify_user) {
        /**
         * *Hook* which allows plugins to run further logic to determine
         * whether a notification should be sent out for this message.
         * @event _converse#shouldNotifyOfGroupMessage
         * @example
         *  api.listen.on('shouldNotifyOfGroupMessage', (should_notify) => {
         *      return should_notify && flurb === floob;
         *  });
         */
        const should_notify = await api.hook('shouldNotifyOfGroupMessage', attrs, true);
        return should_notify;
    }
    return false;
}

/**
 * Is this a XEP-0316 MEP notification for which we should notify the user?
 * @param {import('@converse/headless').MEPMessageAttributes} attrs
 */
async function shouldNotifyOfMEPMessage(attrs) {
    if (!attrs.from_muc) {
        return false;
    }
    const room = await api.rooms.get(attrs.from_muc);
    if (!room) {
        return false;
    }
    const nick = room.get('nick');
    const muc_jid = attrs.from_muc;
    const notify_all = api.settings.get('notify_all_room_messages');
    return (
        notify_all === true ||
        (Array.isArray(notify_all) && notify_all.includes(muc_jid)) ||
        isReferenced(attrs.references, muc_jid, nick)
    );
}

/**
 * Is this message worth drawing the user's attention to? This doesn't
 * consider whether the user is already looking at the chat it was received in.
 * @param {import('./types').MessageNotificationData} data
 * @returns {Promise<boolean>}
 */
export async function isNotableMessage(data) {
    const { attrs } = data;
    if (!attrs || attrs.is_error || ('is_forwarded' in attrs && attrs.is_forwarded)) {
        return false;
    }
    if (attrs.type === 'groupchat') {
        return await shouldNotifyOfGroupMessage(/** @type {MUCMessageAttributes} */ (attrs));
    } else if (attrs.type === 'mep') {
        return await shouldNotifyOfMEPMessage(attrs);
    } else if ('activities' in attrs && attrs.activities?.length) {
        // MEP activities are emitted separately with type "mep" and their own notification policy.
        return false;
    } else if (attrs.is_headline) {
        return !isEmptyMessage(attrs);
    }
    const is_me = Strophe.getBareJidFromJid(attrs.from) === _converse.session.get('bare_jid');
    return !isEmptyMessage(attrs) && !is_me;
}

/**
 * Is this message notable, and is the user not already looking at the chat
 * it was received in?
 * @param {import('./types').MessageNotificationData} data
 * @returns {Promise<boolean>}
 */
async function shouldNotifyOfMessage(data) {
    if (!(await isNotableMessage(data))) {
        return false;
    }
    const { attrs, chatbox } = data;
    if (!attrs.is_headline && api.settings.get('show_desktop_notifications') === 'all') {
        return true;
    }
    // A headline without a feed isn't shown anywhere else
    if (attrs.is_headline && !chatbox) return true;

    return isMessageToHiddenChat(chatbox);
}

export function showFeedbackNotification(data) {
    if (data.klass === 'error' || data.klass === 'warn') {
        const n = new Notification(data.subject, {
            body: data.message,
            lang: i18n.getLocale(),
            icon: api.settings.get('notification_icon'),
        });
        setTimeout(n.close.bind(n), 5000);
    }
}

/**
 * Creates an HTML5 Notification to inform of a change in a
 * contact's chat state.
 * @param {RosterContact} contact
 */
function showChatStateNotification(contact) {
    if (api.settings.get('chatstate_notification_blacklist')?.includes(contact.get('jid'))) {
        // Don't notify if the user is being ignored.
        return;
    }
    const chat_state = contact.presence.get('show');
    let message = null;
    if (chat_state === 'offline') {
        message = __('has gone offline');
    } else if (chat_state === 'away') {
        message = __('has gone away');
    } else if (chat_state === 'dnd') {
        message = __('is busy');
    } else if (chat_state === 'online') {
        message = __('has come online');
    }
    if (message === null) {
        return;
    }
    const n = new Notification(contact.getDisplayName(), {
        body: message,
        lang: i18n.getLocale(),
        icon: api.settings.get('notification_icon'),
    });
    setTimeout(() => n.close(), 5000);
}

/**
 * Shows an HTML5 Notification with the passed in message
 * @param {import('./types').MessageNotificationData} data
 */
function showMessageNotification(data) {
    const { attrs } = data;
    if (attrs.is_error) {
        return;
    }

    if (!areDesktopNotificationsEnabled()) {
        return;
    }
    let title, roster_item;
    const full_from_jid = attrs.from;
    const from_jid = Strophe.getBareJidFromJid(full_from_jid);
    if (attrs.type === 'mep') {
        title = attrs.message;
    } else if (attrs.type === 'headline') {
        if (!from_jid.includes('@') || api.settings.get('allow_non_roster_messaging')) {
            title = __('Notification from %1$s', from_jid);
        } else {
            return;
        }
    } else if (!from_jid.includes('@')) {
        // workaround for Prosody which doesn't give type "headline"
        title = __('Notification from %1$s', from_jid);
    } else if (attrs.type === 'groupchat') {
        title = __('%1$s says', Strophe.getResourceFromJid(full_from_jid));
    } else {
        if (_converse.state.roster === undefined) {
            log.error('Could not send notification, because roster is undefined');
            return;
        }
        roster_item = _converse.state.roster.get(from_jid);
        if (roster_item !== undefined) {
            title = __('%1$s says', roster_item.getDisplayName());
        } else {
            if (api.settings.get('allow_non_roster_messaging')) {
                title = __('%1$s says', from_jid);
            } else {
                return;
            }
        }
    }

    let body;
    if (attrs.type === 'mep') {
        body = attrs.reason;
    } else {
        body = attrs.is_encrypted ? attrs.plaintext : attrs.body;
        if (!body) {
            return;
        }
    }

    const n = new Notification(title, {
        body,
        lang: i18n.getLocale(),
        icon: api.settings.get('notification_icon'),
        requireInteraction: !api.settings.get('notification_delay'),
    });
    if (api.settings.get('notification_delay')) {
        setTimeout(() => n.close(), api.settings.get('notification_delay'));
    }
    n.onclick = function (event) {
        event.preventDefault();
        window.focus();
        const chat = _converse.state.chatboxes.get(from_jid);
        chat.maybeShow(true);
    };
}

export function playSoundNotification() {
    if (api.settings.get('play_sounds') && window.Audio !== undefined) {
        const audioOgg = new Audio(api.settings.get('sounds_path') + 'msg_received.ogg');
        const canPlayOgg = audioOgg.canPlayType('audio/ogg');
        if (canPlayOgg === 'probably') {
            return audioOgg.play();
        }
        const audioMp3 = new Audio(api.settings.get('sounds_path') + 'msg_received.mp3');
        const canPlayMp3 = audioMp3.canPlayType('audio/mp3');
        if (canPlayMp3 === 'probably') {
            audioMp3.play();
        } else if (canPlayOgg === 'maybe') {
            audioOgg.play();
        } else if (canPlayMp3 === 'maybe') {
            audioMp3.play();
        }
    }
}

/**
 * Event handler for the on('message') event. Will call methods
 * to play sounds and show HTML5 notifications.
 * @param {import('./types').MessageNotificationData} data
 */
export async function handleMessageNotification(data) {
    if (!(await shouldNotifyOfMessage(data))) {
        return false;
    }
    /**
     * Triggered when a notification (sound or HTML5 notification) for a new
     * message has will be made.
     * @event _converse#messageNotification
     * @type {import('./types').MessageNotificationData}
     * @example _converse.api.listen.on('messageNotification', data => { ... });
     */
    api.trigger('messageNotification', data);
    try {
        playSoundNotification();
    } catch (error) {
        // Likely "play() failed because the user didn't interact with the document first"
        log.error(error);
    }
    showMessageNotification(data);
}

export function handleFeedback(data) {
    if (areDesktopNotificationsEnabled()) {
        showFeedbackNotification(data);
    }
}

/**
 * Whether the Social app isn't the user's current focus, so a comment on their
 * post is worth a desktop alert. Mirrors {@link isMessageToHiddenChat}: always
 * true under test, and true when the tab is hidden or another app is active.
 * @returns {boolean}
 */
function isSocialAppHidden() {
    return isTestEnv() || document.hidden || api.apps?.getActive?.()?.name !== 'social';
}

/**
 * Show an HTML5 Notification for new activity on one of the user's own posts.
 * Clicking it asks the Social app to open the post's comment thread.
 * @param {string} title
 * @param {string} body
 * @param {PostRef} ref
 */
function showMicroblogNotification(title, body, ref) {
    const n = new Notification(title, {
        body,
        lang: i18n.getLocale(),
        icon: api.settings.get('notification_icon'),
        requireInteraction: !api.settings.get('notification_delay'),
    });
    if (api.settings.get('notification_delay')) {
        setTimeout(() => n.close(), api.settings.get('notification_delay'));
    }
    n.onclick = function (event) {
        event.preventDefault();
        window.focus();
        // The Social app (converse-app-social) listens for this to switch to the
        // Social view and open the post's comment thread.
        api.trigger('openMicroblogPost', ref);
    };
}

/**
 * Event handler for on('microblogNotification'). Raises a desktop notification
 * (and sound) for a comment on, or a ♥ like of, one of the user's own posts,
 * subject to the same enabled/visibility gating as chat messages.
 * @param {MicroblogNotificationData} data
 */
export function handleMicroblogNotification(data) {
    if (data?.type !== 'comment' && data?.type !== 'like') {
        return;
    }
    if (!areDesktopNotificationsEnabled()) {
        return;
    }
    // Suppress when the user is already looking at the Social app (unless they've
    // opted into notifications for everything), matching the chat "hidden" gate.
    if (api.settings.get('show_desktop_notifications') !== 'all' && !isSocialAppHidden()) {
        return;
    }
    try {
        playSoundNotification();
    } catch (error) {
        // Likely "play() failed because the user didn't interact with the document first"
        log.error(error);
    }
    const { comment, post, ref } = data;
    const name = comment.getDisplayName() || comment.get('author_name') || comment.get('author_jid') || __('Someone');
    let title, body;
    if (data.type === 'like') {
        title = __('%1$s liked your post', name);
        // The ♥ marker makes a poor body; show what was liked (the post's text).
        body = post?.get('title') || post?.get('content') || __('Someone liked your post');
    } else {
        title = __('%1$s commented on your post', name);
        body = comment.get('title') || comment.get('content') || __('New comment on your post');
    }
    showMicroblogNotification(title, body, ref);
}

/**
 * Event handler for on('contactPresenceChanged').
 * Will show an HTML5 notification to indicate that the chat status has changed.
 * @param {RosterContact} contact
 */
export function handleChatStateNotification(contact) {
    if (areDesktopNotificationsEnabled() && api.settings.get('show_chat_state_notifications')) {
        showChatStateNotification(contact);
    }
}

/**
 * @param {RosterContact} contact
 */
function showContactRequestNotification(contact) {
    const n = new Notification(contact.getDisplayName(), {
        body: __('wants to be your contact'),
        lang: i18n.getLocale(),
        icon: api.settings.get('notification_icon'),
    });
    setTimeout(() => n.close(), 5000);
}

/**
 * @param {RosterContact} contact
 */
export function handleContactRequestNotification(contact) {
    if (areDesktopNotificationsEnabled()) {
        showContactRequestNotification(contact);
    }
}

export function requestPermission() {
    if (supports_html5_notification && !['denied', 'granted'].includes(Notification.permission)) {
        // Ask user to enable HTML5 notifications
        Notification.requestPermission();
    }
}
