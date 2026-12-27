/**
 * @typedef {import('../chat/model.js').default} ChatBox
 */
import { Strophe } from 'strophe.js';
import log from '@converse/log';
import _converse from '../../shared/_converse.js';
import { shouldClearCache } from '../../utils/session.js';
import * as constants from '../../shared/constants.js';

/**
 * Removes the account's stored list of chats, the chats on it, and all of its
 * stored messages, also of chats that are no longer on the list. A failure is
 * only logged, since the session has to end regardless.
 * @param {import('@converse/skeletor').PersistentStorage} storage
 * @param {string} bare_jid
 */
async function clearStorage(storage, bare_jid) {
    const { name, store } = storage;
    try {
        const keys = await store.keys();
        // A list of messages has a key that ends in the account they belong to, and
        // starts the keys of the messages on it. The store can be shared with other
        // accounts, whose messages with this one also have its JID in their keys.
        const lists = keys.filter(
            (k) => /^converse\.(messages|muc-private-msgs)-/.test(k) && k.endsWith(`-${bare_jid}`),
        );
        // `clear` misses the chats when the account's JID has a character in it
        // that's special in a regular expression, such as `+`.
        const stale = keys.filter((k) => lists.includes(k) || [name, ...lists].some((l) => k.startsWith(`${l}-`)));
        await Promise.all(stale.map((k) => store.removeItem(k)));
        await storage.clear();
    } catch (e) {
        log.error(e);
    }
}

/**
 * @param {import('../../shared/types').ClearSessionReason} [reason]
 */
export async function onClearSession(reason) {
    // One that waits for something of the session may never finish.
    creating.clear();

    const { chatboxes } = _converse.state;
    const isChat = /** @param {ChatBox} c */ (c) => c.get('type') !== constants.CONTROLBOX_TYPE;

    if (chatboxes.keepThrough(reason)) {
        // The rooms are kept as they are through an anonymous reconnection, to
        // be rejoined. Their cache is cleared once the session ends. The other
        // chats were had as the old account, which never comes back, so they
        // go, with what's stored of them.
        const dropped = chatboxes.filter((c) => isChat(c) && !c.survivesReset());
        await Promise.all(dropped.map((c) => c.clearCache()));
        dropped.forEach((c) => {
            c.destroy();
            c.unload();
        });
        return;
    }

    // No chats are kept in memory, since the session has ended. The control box
    // is, since it shows the login form.
    const { storage } = chatboxes;
    const chats = chatboxes.filter(isChat);
    chatboxes.remove(chats);
    chats.forEach((c) => c.unload());

    // The store is let go of as well, until the next login. Saving what's
    // still in memory, such as the control box, would otherwise replace the
    // stored list of chats with one that leaves them out, or write to a store
    // that's being cleared.
    chatboxes.trigger('unload');
    // Skeletor's `storage` setter only takes a store.
    chatboxes._storage = undefined;

    if (shouldClearCache(_converse)) {
        // Batched writes would otherwise land after the store is cleared.
        storage?.flush();
        await Promise.all([...chats.map((c) => c.clearCache()), storage && clearStorage(storage, chatboxes.bare_jid)]);
    }
}

/**
 * The chats that are being created, by JID.
 * @type {Map<string, Promise<ChatBox|null>>}
 */
const creating = new Map();

/**
 * Creates a chat, unless there's one already, or one on its way: a chat's
 * first messages can arrive together, and each asks for it. With a chat of
 * its own for each, only one would be kept, and the others' messages lost.
 * @param {string} jid
 * @param {Record<string, any>} attrs
 * @param {new (attrs: object, options: object) => ChatBox} Model
 * @returns {Promise<ChatBox|null>} Null if it can't be created, or the JID has a chat of another type
 */
export async function createChatBox(jid, attrs, Model) {
    jid = Strophe.getBareJidFromJid(jid.toLowerCase());
    // Looked up in the same tick as a creation is recorded, so that none can finish in between.
    const existing = _converse.state.chatboxes.get(jid) ?? creating.get(jid);
    if (existing) {
        const chatbox = await existing;
        if (!(chatbox instanceof Model)) return null;

        if (Object.keys(attrs).length) chatbox.save({ ...attrs, jid, id: jid });
        return chatbox;
    }
    const creation = initChatBox(jid, attrs, Model).finally(() => {
        if (creating.get(jid) === creation) creating.delete(jid);
    });
    creating.set(jid, creation);
    // Awaited here, so that the first to ask for the chat is also the first to get it.
    return await creation;
}

/**
 * @param {string} jid - A bare JID
 * @param {Record<string, any>} attrs
 * @param {new (attrs: object, options: object) => ChatBox} Model
 * @returns {Promise<ChatBox|null>}
 */
async function initChatBox(jid, attrs, Model) {
    let chatbox;
    try {
        chatbox = new Model({ ...attrs, jid, id: jid }, { 'collection': _converse.state.chatboxes });
    } catch (e) {
        log.error(e);
        return null;
    }
    await chatbox.initialized;
    if (!chatbox.isValid()) {
        chatbox.destroy();
        return null;
    }
    _converse.state.chatboxes.add(chatbox);
    return chatbox;
}
