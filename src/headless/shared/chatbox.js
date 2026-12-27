import { Model } from '@converse/skeletor';
import api from './api/index.js';
import { isUniView } from '../utils/session.js';
import _converse from './_converse.js';
import converse from './api/public.js';
import log from '@converse/log';
import ModelWithMessages from './model-with-messages.js';

const { u } = converse.env;

/**
 * @returns {string[]} The JIDs of the chats that the site opens by itself.
 */
export function getAutoJoinedJIDs() {
    const room_jids = api.settings.get('auto_join_rooms').map((s) => (s instanceof Object ? s.jid : s));
    return api.settings.get('auto_join_private_chats').concat(room_jids);
}

/**
 * Why a chat with these attributes isn't allowed, if it isn't.
 * @param {import('@converse/skeletor').ModelAttributes} attrs
 * @returns {string|undefined}
 */
function whyInvalid(attrs) {
    if (!attrs.jid) {
        return 'Ignored ChatBox without JID';
    }
    const { settings } = api;
    if (settings.get('singleton') && !settings.get('auto_join_on_invite') && !getAutoJoinedJIDs().includes(attrs.jid)) {
        const msg = `${attrs.jid} is not allowed because singleton is true and it's not being auto_joined`;
        log.warn(msg);
        return msg;
    }
}

/**
 * Base class for all chat boxes. Provides common methods.
 */
export default class ChatBoxBase extends ModelWithMessages(Model) {
    initialize() {
        super.initialize();
        const jid = this.get('jid');
        if (!jid) {
            // XXX: The `validate` method will prevent this model
            // from being persisted if there's no jid, but that gets
            // called after model instantiation, so we have to deal
            // with invalid models here also.
            // This happens when the controlbox is in browser storage,
            // but we're in embedded mode.
            return;
        }
        this.set({ 'box_id': `box-${jid}` });
    }

    /**
     * Whether a chat with these attributes is to be created, when it's
     * restored from storage. Asked before the chat exists, since a chat sets
     * itself up as soon as it's made, and a MUC joins.
     * @param {import('@converse/skeletor').ModelAttributes} attrs
     * @returns {boolean}
     */
    static shouldCreate(attrs) {
        return !whyInvalid(attrs);
    }

    /**
     * @param {import('@converse/skeletor').ModelAttributes} attrs
     */
    validate(attrs) {
        return whyInvalid(attrs);
    }

    /**
     * @param {boolean} force
     */
    maybeShow(force) {
        if (isUniView()) {
            const filter = (c) => !c.get('hidden') && c.get('jid') !== this.get('jid') && c.get('id') !== 'controlbox';
            const other_chats = _converse.state.chatboxes.filter(filter);
            if (force || other_chats.length === 0) {
                // We only have one chat visible at any one time.
                // So before opening a chat, we make sure all other chats are hidden.
                other_chats.forEach((c) => u.safeSave(c, { hidden: true }));
                u.safeSave(this, { hidden: false, closed: false });
                this.trigger('show');
            }
            return this;
        }
        // Overlayed view mode
        u.safeSave(this, { hidden: false, closed: false });
        this.trigger('show');
        return this;
    }

    async shouldDestroyOnClose() {
        /**
         * *Hook* which allows plugins to determine whether a chat should be destroyed when it's closed.
         * For example, used by the converse-dragresize plugin to prevent resized chats
         * from being destroyed, thereby losing the resize dimensions.
         * @event _converse#shouldDestroyOnClose
         * @param {ChatBoxBase} chatbox
         * @param {boolean} should_destroy
         */
        return await api.hook('shouldDestroyOnClose', this, true);
    }

    /**
     * Whether the chat is kept through an anonymous reconnection, for which
     * the server gives out a new account. A chat that was had as the old
     * account isn't, since it's no longer ours to carry on.
     * @returns {boolean}
     */
    survivesReset() {
        return false;
    }

    /**
     * Removes what's stored of the chat, other than the chat itself, when the
     * session ends on a device that doesn't keep its cache.
     */
    async clearCache() {
        await this.messages?.clearStore({ silent: true });
    }

    /**
     * Lets go of the chat in memory without closing it: nothing is sent, and
     * what's stored of it is kept, for the next time its account logs in on
     * a device that keeps its cache.
     */
    unload() {
        clearTimeout(this.chat_state_timeout);
        delete this.chat_state_timeout;
        super.unload();
    }

    /**
     * @param {Record<string, any>} [_ev]
     */
    async close(_ev) {
        if (await this.shouldDestroyOnClose()) {
            try {
                await new Promise((success, reject) => {
                    return this.destroy({
                        success,
                        error: (_m, e) => reject(e),
                    });
                });
            } catch (e) {
                log.debug(e);
            }
        } else {
            u.safeSave(this, { closed: true });
        }

        if (api.settings.get('clear_messages_on_reconnection')) {
            await this.clearMessages({ keep_pending: true });
        }
        /**
         * Triggered once a chatbox has been closed.
         * @event _converse#chatBoxClosed
         * @type {ChatBoxBase}
         * @example _converse.api.listen.on('chatBoxClosed', chat => { ... });
         */
        api.trigger('chatBoxClosed', this);
    }

    announceReconnection() {
        /**
         * Triggered whenever a `ChatBox` instance has reconnected after an outage
         * @event _converse#onChatReconnected
         * @type {ChatBoxBase}
         * @example _converse.api.listen.on('onChatReconnected', chat => { ... });
         */
        api.trigger('chatReconnected', this);
    }

    async onReconnection() {
        if (api.settings.get('clear_messages_on_reconnection')) {
            await this.clearMessages({ keep_pending: true });
        }
        this.sendPendingMessages();
        this.announceReconnection();
    }
}
