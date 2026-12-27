/**
 * @typedef {import('../../shared/chatbox').default} ChatBoxBase
 */
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import log from '@converse/log';
import { Collection } from '@converse/skeletor';
import { ANONYMOUS_RESET } from '../../shared/constants.js';
import { getAutoJoinedJIDs } from '../../shared/chatbox.js';
import { initStorage } from '../../utils/storage.js';
import { isResumed, isUniView } from '../../utils/session.js';

/**
 * Opens the stored chat of a page in singleton mode if none of its stored chats
 * would be on screen otherwise, since the user has no way to open it. In
 * overlayed view mode, a hidden chat is a minimized one, and stays that way.
 * @param {import('@converse/skeletor').ModelAttributes[]} chats
 */
function openSingletonChat(chats) {
    const is_uniview = isUniView();
    if (chats.some((c) => !c.closed && !(is_uniview && c.hidden))) return chats;

    const jids = getAutoJoinedJIDs();
    const chat = chats.find((c) => jids.includes(c.jid));
    return chats.map((c) => (c === chat ? { ...c, closed: false, hidden: !is_uniview && c.hidden } : c));
}

/**
 * @extends {Collection<ChatBoxBase>}
 */
class ChatBoxes extends Collection {
    /**
     * @param {ChatBoxBase[]} models
     * @param {import('@converse/skeletor').CollectionOptions<ChatBoxBase>} options
     */
    constructor(models, options) {
        super(models, Object.assign({ comparator: 'time_opened' }, options));
    }

    /**
     * Leaves out the stored chats that their type says not to create (see
     * `shouldCreate` on {@link ChatBoxBase}), before they're created, and those
     * of a type that isn't registered, since its plugin isn't loaded.
     *
     * What was read is left out altogether if the session has ended in the
     * meantime. The chats in memory are returned instead, since those that
     * aren't returned are removed, the control box included.
     * @param {any} resp
     * @param {{ from?: import('@converse/skeletor').PersistentStorage }} [options] - `from` is the store that was read.
     */
    parse(resp, { from } = {}) {
        if (!Array.isArray(resp)) return resp;

        if (from && from !== this.storage) return this.models;

        const chats = resp.filter((attrs) => {
            const ChatBox = attrs?.type && api.chatboxes.registry.get(attrs.type);
            if (!ChatBox) return false;

            return ChatBox.shouldCreate?.(attrs) ?? true;
        });
        return api.settings.get('singleton') ? openSingletonChat(chats) : chats;
    }

    // Whether the chats in memory were kept through an anonymous reconnection
    // that's underway. They aren't read from the cache again then, since that
    // would replace them with what's stored for the new account: nothing.
    #kept = false;

    /**
     * Called when the session is cleared. The chats that survive it (see
     * `survivesReset` on {@link ChatBoxBase}) are kept in memory through an
     * anonymous reconnection, provided that the chats were read to begin
     * with: a first connection that's retried has none yet.
     * @param {import('../../shared/types').ClearSessionReason} [reason]
     * @returns {boolean} Whether those chats are kept.
     */
    keepThrough(reason) {
        this.#kept = reason === ANONYMOUS_RESET && this.#read;
        if (!this.#kept) this.#read = false;

        return this.#kept;
    }

    /**
     * @param {Collection} collection
     */
    onChatBoxesFetched(collection) {
        collection.filter((c) => !c.isValid()).forEach((c) => c.destroy());
        /**
         * Triggered once all chat boxes have been recreated from the browser cache
         * @event _converse#chatBoxesFetched
         * @example _converse.api.listen.on('chatBoxesFetched', () => { ... });
         */
        api.trigger('chatBoxesFetched');
    }

    /**
     * @param {boolean} reconnecting
     */
    onConnected(reconnecting) {
        const kept = this.#kept;
        this.#kept = false;
        // The store was let go of if the connection dropped while the chats were
        // still being read, so they're yet to be read.
        const keeps_store = reconnecting && !!this.storage;
        // A resumed session read its chats before connecting, unless that failed.
        if (keeps_store || kept || (isResumed(_converse) && this.#read)) return;

        this.fetchCached();
    }

    // Whether the last read of the chats from the cache succeeded.
    #read = false;

    /**
     * Loads the chats from the cache.
     * @returns {Promise<boolean>} Whether the cache could be read.
     */
    fetchCached() {
        this.bare_jid = _converse.session.get('bare_jid');
        initStorage(this, `converse.chatboxes-${this.bare_jid}`);
        const { storage } = this;
        this.#read = false;
        return new Promise((resolve) => {
            this.fetch({
                add: true,
                from: storage,
                success: (c) => {
                    if (this.storage !== storage) return resolve(false);

                    this.#read = true;
                    this.onChatBoxesFetched(c);
                    resolve(true);
                },
                error: (_c, e) => {
                    log.error(e);
                    resolve(false);
                },
            });
        });
    }

    /**
     * @param {import('./types').CreateModelAttributes} attrs
     * @param {import('@converse/skeletor').ModelOptions} options
     */
    createModel(attrs, options) {
        if (!attrs.type) {
            throw new Error('You need to specify a type of chatbox to be created');
        }
        const ChatBox = api.chatboxes.registry.get(attrs.type);
        return new ChatBox(attrs, options);
    }
}

export default ChatBoxes;
