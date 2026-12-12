/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 *
 * XEP-0147 (XMPP URI Scheme Query Components) dispatch: parses an `xmpp:` URI (via
 * the pure ./xmpp-uri.js helpers) and performs the corresponding in-app action.
 * State-mutating actions (roster / subscription changes, joining a groupchat)
 * ask the user to confirm first, per XEP-0147's Security Considerations.
 */
import { api, log } from '@converse/headless';
import { __ } from 'i18n';
import { parseXMPPURI, firstValue, isHandledXMPPURI, DEFAULT_ACTION } from './xmpp-uri.js';

/**
 * Show a confirmation dialog for a state-mutating action.
 * @param {string} message
 * @returns {Promise<boolean>}
 */
async function confirmAction(message) {
    const result = await api.confirm(__('Confirm'), message);
    return result !== false;
}

/**
 * The question to ask before a roster link changes a contact's name or groups.
 * @param {string} jid
 * @param {import('@converse/headless').RosterContact} contact
 * @param {{ name?: string, groups?: string[] }} attrs
 * @returns {string}
 */
function askToChange(jid, contact, { name, groups }) {
    const renames = !!name && name !== contact.get('nickname');
    const regroups = !!groups && contact.differsFrom({ groups });
    if (renames && regroups) {
        return __('Change the name of %1$s to %2$s, and their groups to %3$s?', jid, name, groups.join(', '));
    }
    if (renames) return __('Change the name of %1$s to %2$s?', jid, name);
    return __('Change the groups of %1$s to %2$s?', jid, groups.join(', '));
}

/** How long a groupchat link waits for the automatically joined groupchats before asking anyway. */
const AUTO_JOIN_WAIT_MS = 5000;

/**
 * Resolves once the groupchats joined automatically (the `auto_join_rooms`
 * setting and autojoin bookmarks) are open, or after {@link AUTO_JOIN_WAIT_MS}:
 * neither signal fires when joining or fetching the bookmarks fails.
 * @returns {Promise<void>}
 */
async function waitForAutoJoin() {
    const waits = [api.waitUntil('roomsAutoJoined')];
    if (api.settings.get('allow_bookmarks')) waits.push(api.waitUntil('bookmarksInitialized'));

    let timer;
    const timeout = new Promise((resolve) => (timer = setTimeout(resolve, AUTO_JOIN_WAIT_MS)));
    await Promise.race([Promise.allSettled(waits), timeout]);
    clearTimeout(timer);
}

/**
 * Perform the in-app action for an `xmpp:` URI (XEP-0147). No-op (returns false)
 * for a URI whose action we don't handle. Errors are logged and shown in a
 * toast, never thrown.
 * @param {string} href
 * @returns {Promise<boolean>} Whether the URI was handled.
 */
export async function dispatchXMPPURI(href) {
    // Deliberately the same predicate the link template gates on, so a URI can
    // never be advertised as handled and then quietly dropped here (or vice
    // versa) depending on whether it was clicked in a message or handed over by
    // the OS protocol handler.
    if (!isHandledXMPPURI(href)) return false;

    const { jid, action, params } = parseXMPPURI(href);
    const querytype = action ?? DEFAULT_ACTION;

    try {
        switch (querytype) {
            case 'message': {
                // XEP-0147 says a message action opens a compose interface, not send.
                // The `body` seeds the composer draft.
                const body = firstValue(params.body);
                if (body) {
                    // Seeding the draft would overwrite an unsent message the user is
                    // already composing to this JID; confirm before clobbering it.
                    const existing = await api.chats.get(jid);
                    const draft = existing?.get('draft');
                    if (
                        draft &&
                        draft !== body &&
                        !(await confirmAction(__('Replace your unsent message to %1$s?', jid)))
                    ) {
                        // Declined: open the chat but keep their draft, drop the body.
                        api.trigger('openConversation', { view: 'chat', jid });
                        break;
                    }
                }
                const attrs = body ? { draft: body } : {};
                api.trigger('openConversation', { view: 'chat', jid, attrs });
                break;
            }
            case 'join': {
                const password = firstValue(params.password);
                const nick = firstValue(params.nick);
                // Joining hands the room our nick (and, in a non-anonymous room,
                // our JID), and a link only says where it points, not what that
                // room is. An open room has already had both, as has one about
                // to be joined automatically (a cold link arrives straight after
                // login), so don't ask about one of those.
                let room = await api.rooms.get(jid);
                if (!room) {
                    await waitForAutoJoin();
                    room = await api.rooms.get(jid);
                }
                if (!room) {
                    const message = nick
                        ? __('Join the groupchat %1$s as %2$s?', jid, nick)
                        : __('Join the groupchat %1$s?', jid);
                    if (!(await confirmAction(message))) break;
                }
                const attrs = {};
                if (password) attrs.password = password;
                if (nick) attrs.nick = nick;
                // Via `openConversation` too: the password/nick are seeded onto the
                // model and deliberately never enter the hash (XEP-0147 Security
                // Considerations).
                api.trigger('openConversation', { view: 'room', jid, attrs });
                break;
            }
            case 'roster': {
                // The plain roster action adds/edits a roster item without a presence
                // subscription (that's the separate `subscribe` action). A name or
                // groups the link leaves out are kept.
                /** @type {{ jid: string, name?: string, groups?: string[] }} */
                const attrs = { jid };
                const name = firstValue(params.name);
                if (name) attrs.name = name;
                if (params.group) attrs.groups = [].concat(params.group);

                const contact = await api.contacts.get(jid);
                let question;
                if (contact?.isOnServerRoster()) {
                    if (!contact.differsFrom(attrs)) break;
                    question = askToChange(jid, contact, attrs);
                } else if (contact?.get('requesting')) {
                    // Adding them lets them see our presence.
                    question = __("Accept %1$s's contact request?", jid);
                } else {
                    question = __('Add %1$s to your contacts?', jid);
                }
                if (!(await confirmAction(question))) break;
                await api.contacts.add(attrs, true, false);
                break;
            }
            case 'subscribe': {
                if (!(await confirmAction(__('Send a contact request to %1$s?', jid)))) break;
                const message = firstValue(params.message) || '';
                const contact = await api.contacts.get(jid);
                if (contact) contact.subscribeToPresence(message);
                else await api.contacts.add({ jid }, true, true, message);
                break;
            }
            case 'remove': {
                if (!(await confirmAction(__('Remove %1$s from your contacts?', jid)))) break;
                await api.contacts.remove(jid, true);
                break;
            }
            case 'unsubscribe': {
                if (!(await confirmAction(__('Stop receiving presence updates from %1$s?', jid)))) break;
                await api.user.presence.send({ type: 'unsubscribe', to: jid });
                break;
            }
        }
    } catch (e) {
        log.error(e);
        api.toast?.show('xmpp-uri-error', {
            type: 'danger',
            body: __('Sorry, something went wrong while following the link to %1$s', jid),
        });
    }
    return true;
}
