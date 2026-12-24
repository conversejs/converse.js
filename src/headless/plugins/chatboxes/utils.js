/**
 * @typedef {import('../chat/model.js').default} ChatBox
 */
import { Strophe } from 'strophe.js';
import log from '@converse/log';
import _converse from '../../shared/_converse.js';
import { shouldClearCache } from '../../utils/session.js';
import * as constants from '../../shared/constants.js';

/**
 * Removes the stored list of chats, and the chats on it. A failure is only
 * logged, since the session has to end regardless.
 * @param {import('@converse/skeletor').PersistentStorage} storage
 */
async function clearStorage(storage) {
    const { name, store } = storage;
    try {
        // `clear` misses the chats when the account's JID has a character in it
        // that's special in a regular expression, such as `+`.
        const keys = (await store.keys()).filter((k) => k.startsWith(`${name}-`));
        await Promise.all(keys.map((k) => store.removeItem(k)));
        await storage.clear();
    } catch (e) {
        log.error(e);
    }
}

/**
 * @param {import('../../shared/types').ClearSessionReason} [reason]
 */
export async function onClearSession(reason) {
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
        await Promise.all([...chats.map((c) => c.clearCache()), storage && clearStorage(storage)]);
    }
}

/**
 * @param {string} jid
 * @param {Record<string, any>} attrs
 * @param {new (attrs: object, options: object) => ChatBox} Model
 */
export async function createChatBox(jid, attrs, Model) {
    jid = Strophe.getBareJidFromJid(jid.toLowerCase());
    Object.assign(attrs, { 'jid': jid, 'id': jid });
    let chatbox;
    try {
        chatbox = new Model(attrs, { 'collection': _converse.state.chatboxes });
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
