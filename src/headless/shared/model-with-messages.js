import { filesize } from 'filesize';
import pick from 'lodash-es/pick.js';
import debounce from 'lodash-es/debounce.js';
import { getOpenPromise } from '@converse/openpromise';
import { Model } from '@converse/skeletor';
import log from '@converse/log';
import { initStorage } from '../utils/storage.js';
import { isAppHidden } from '../utils/environment.js';
import * as constants from './constants.js';
import converse from './api/public.js';
import api from './api/index.js';
import { isNewMessage } from '../plugins/chat/utils.js';
import _converse from './_converse.js';
import * as errors from './errors.js';
import { sendMarker, sendReceiptStanza, sendRetractionMessage } from './actions.js';
import { parseMessage } from '../plugins/chat/parsers.js';
import { getStanzaIDsByJID } from './parsers.js';
import { isUploadableFile } from './http-upload.js';

const { Strophe, stx, u } = converse.env;
const { CORRECTED_ATTRS } = constants;

// How many code points of the replied-to message to quote in the XEP-0461
// compatibility fallback. Matches the preview length shown by the reply-context
// UI (shared/chat/reply-context.js), so we never quote more than we'd display.
const REPLY_FALLBACK_QUOTE_LENGTH = 80;

/**
 * Whether a stored message and the attributes of an incoming one are from the same sender,
 * for the purposes of XEP-0308 corrections.
 * @param {import('./message').default} message
 * @param {Record<string, any>} attrs - Attributes representing a received message
 * @returns {boolean}
 */
function isFromSameSender(message, attrs) {
    if (attrs.type === 'groupchat' && attrs.occupant_id) {
        return message.get('occupant_id') == attrs.occupant_id;
    }
    return message.get('from') === attrs.from && message.get('occupant_id') == null;
}

/**
 * Whether the attributes of an incoming message are those of a version of a
 * corrected message (XEP-0308) which we already have: its original, or one of
 * its corrections. That's for a server that sends a version again without the
 * stanza-id that would tell, such as in the history of a room that's rejoined.
 * @param {import('./message').default} message
 * @param {Record<string, any>} attrs - Attributes representing a received message
 * @returns {boolean}
 */
function isKnownVersion(message, { msgid, replace_id, body, ...attrs }) {
    if (!msgid || !message.get('edited') || !isFromSameSender(message, attrs)) return false;
    if (replace_id) return !!message.get('correction_msgids')?.includes(msgid);

    return message.get('msgid') === msgid && Object.values(message.get('older_versions') ?? {}).includes(body);
}

/**
 * Whether a message, or its retraction, waits for a session to be sent.
 * @param {Record<string, any>} attrs - The attributes of a message
 * @returns {boolean}
 */
function isPending({ send_status, retraction_pending }) {
    return send_status === 'pending' || !!retraction_pending;
}

/**
 * Runs `callback` while holding a lock that all tabs of the browser share, so
 * that only one of them does what it guards. Without the Web Locks API, as
 * under Node, there's one process per account and the callback just runs.
 * @param {string} name
 * @param {() => Promise<void>} callback
 * @returns {Promise<void>}
 */
function withLock(name, callback) {
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(name, callback) : callback();
}

/**
 * Reads what's stored of a message, which another tab may have changed.
 * @param {import('./message').default} message
 * @returns {Promise<Record<string, any>|null>}
 */
function readStored(message) {
    return new Promise((resolve) => message.sync('read', message, { success: resolve, error: () => resolve(null) }));
}

/**
 * Adds a messages collection to a model and various methods related to sending
 * and receiving chat messages.
 *
 * This model should be UX-agnostic, except when it comes to the rendering of
 * messages. So there's no assumption of uniformity with regards to UI elements
 * represented by this object.
 *
 * @template {import('./types').ModelExtender} T
 * @param {T} BaseModel
 * @returns {T & import('./types').Constructor<import('./types').MessagesAware>}
 */
export default function ModelWithMessages(BaseModel) {
    /**
     * @typedef {import('../plugins/chat/model').default} ChatBox
     * @typedef {import('../plugins/muc/muc').default} MUC
     * @typedef {import('../plugins/muc/parsers').MUCMessageAttributes} MUCMessageAttributes
     * @typedef {import('../shared/types').ErrorMessageAttributes} ErrorMessageAttributes
     * @typedef {import('../shared/types').InfoMessageAttributes} InfoMessageAttributes
     * @typedef {import('../shared/types').MessageAttributes} MessageAttributes
     * @typedef {import('./message').default} BaseMessage
     */

    return class ModelWithMessages extends BaseModel {
        /** @param {...any} args */
        constructor(...args) {
            super(args[0], args[1]);
            this.disable_mam = false;
        }

        initialize() {
            super.initialize();

            this.initUI();
            this.initMessages();
            this.initNotifications();

            this.ui.on('change:scrolled', () => this.onScrolledChanged());
        }

        initNotifications() {
            this.notifications = new Model();
        }

        initUI() {
            this.ui = new Model();
        }

        /**
         * @returns {string}
         */
        getDisplayName() {
            return this.get('jid');
        }

        canPostMessages() {
            // Can be overridden in subclasses.
            return true;
        }

        /**
         * Queue the creation of a message, to make sure that we don't run
         * into a race condition whereby we're creating a new message
         * before the collection has been fetched.
         * @param {MessageAttributes|ErrorMessageAttributes|InfoMessageAttributes} attrs
         * @param {import('@converse/skeletor').FetchOrCreateOptions} [options]
         */
        async createMessage(attrs, options) {
            attrs.time = attrs.time || new Date().toISOString();
            await this.messages.fetched;
            return this.messages.create(attrs, options);
        }

        getMessagesCacheKey() {
            return `converse.messages-${this.get('jid')}-${_converse.session.get('bare_jid')}`;
        }

        getMessagesCollection() {
            return new _converse.exports.Messages();
        }

        getNotificationsText() {
            const { __ } = _converse;
            if (this.notifications?.get('chat_state') === constants.COMPOSING) {
                return __('%1$s is typing', this.getDisplayName());
            } else if (this.notifications?.get('chat_state') === constants.PAUSED) {
                return __('%1$s has stopped typing', this.getDisplayName());
            } else if (this.notifications?.get('chat_state') === constants.GONE) {
                return __('%1$s has gone away', this.getDisplayName());
            } else {
                return '';
            }
        }

        initMessages() {
            this.messages = this.getMessagesCollection();
            this.messages.fetched = getOpenPromise();
            this.messages.chatbox = this;
            initStorage(this.messages, this.getMessagesCacheKey());

            this.listenTo(this.messages, 'add', (m) => this.onMessageAdded(m));
            this.listenTo(this.messages, 'change:upload', (m) => this.onMessageUploadChanged(m));
            this.listenTo(this.messages, 'change:correcting', (m) => this.onMessageCorrecting(m));
        }

        /**
         * Lets go of the messages in memory, keeping what's stored of them.
         */
        unload() {
            this.messages?.trigger('unload');
            this.messages?.stopListening();
            this.stopListening();
        }

        fetchMessages() {
            if (this.messages.fetched_flag) {
                log.info(`Not re-fetching messages for ${this.get('jid')}`);
                return this.messages.fetched;
            }
            this.messages.fetched_flag = true;
            const resolve = this.messages.fetched.resolve;
            this.messages.fetch({
                add: true,
                success: () => {
                    this.afterMessagesFetched();
                    resolve();
                },
                error: () => {
                    this.afterMessagesFetched();
                    resolve();
                },
            });
            return this.messages.fetched;
        }

        afterMessagesFetched() {
            this.pruneHistoryWhenScrolledDown();
            /**
             * Triggered whenever a {@link ModelWithMessages}
             * has fetched its messages from the local cache.
             * @event _converse#afterMessagesFetched
             * @type {ModelWithMessages}
             * @example _converse.api.listen.on('afterMessagesFetched', (model) => { ... });
             */
            api.trigger('afterMessagesFetched', this);
            // Those of a chat that's opened or loaded once the session is already there.
            this.sendPendingMessages();
        }

        /**
         * @param {MessageAttributes|Error} _attrs_or_error
         */
        async onMessage(_attrs_or_error) {
            throw new errors.MethodNotImplementedError('onMessage is not implemented');
        }

        /**
         * @param {BaseMessage} message
         * @param {MessageAttributes} attrs
         * @returns {Promise<object>}
         */
        async getUpdatedMessageAttributes(message, attrs) {
            let new_attrs;
            if (!attrs.error_type && message.get('error_type') === 'Decryption') {
                // Looks like we have a failed decrypted message stored, and now
                // we have a properly decrypted version of the same message.
                // See issue: https://github.com/conversejs/converse.js/issues/2733#issuecomment-1035493594
                new_attrs = Object.assign({}, attrs, {
                    error_condition: undefined,
                    error_message: undefined,
                    error_text: undefined,
                    error_type: undefined,
                    is_archived: attrs.is_archived,
                    is_ephemeral: false,
                    is_error: false,
                });
            } else {
                new_attrs = {
                    is_archived: attrs.is_archived,
                    // A correction's time is when it was edited, not when the message was sent
                    ...(attrs.is_archived && attrs.time && !attrs.replace_id && { time: attrs.time }),
                };
            }
            // A correction we have may have been without the stanza-id that this copy of it has.
            if (attrs.replace_id) Object.assign(new_attrs, message.getCorrectionIDs(attrs));

            /**
             * *Hook* which allows plugins to update the attributes that will be
             * set on an existing message when new attributes are received.
             * @event _converse#getUpdatedMessageAttributes
             */
            return await api.hook('getUpdatedMessageAttributes', message, new_attrs, attrs);
        }

        /**
         * @param {BaseMessage} message
         * @param {MessageAttributes} attrs
         */
        async updateMessage(message, attrs) {
            const new_attrs = await this.getUpdatedMessageAttributes(message, attrs);
            if (new_attrs) message.save(new_attrs);
        }

        /**
         * Finds the message which is corrected by the XEP-0308 correction
         * represented by the passed in attributes.
         * If the original hasn't been received yet, that is the message saved from
         * an earlier correction of it.
         * @param {MessageAttributes|MUCMessageAttributes} attrs - Attributes representing a received
         *  correction, as returned by {@link parseMessage}
         * @returns {BaseMessage|undefined}
         */
        getCorrectedMessage(attrs) {
            if (!attrs.replace_id || !attrs.from) {
                return;
            }
            return this.messages.models.find(
                (m) =>
                    (m.get('msgid') === attrs.replace_id || m.get('replace_id') === attrs.replace_id) &&
                    isFromSameSender(m, attrs),
            );
        }

        /**
         * Determines whether the given attributes of an incoming message
         * represent a XEP-0308 correction and, if so, handles it appropriately.
         * Also handles the original version of a message of which a correction
         * was received first (e.g. when paging back through the archive).
         * @param {MessageAttributes|MUCMessageAttributes} attrs - Attributes representing a received
         *  message, as returned by {@link parseMessage}
         * @returns {Promise<BaseMessage|void>} Returns the corrected
         *  message or `undefined` if not applicable.
         */
        async handleCorrection(attrs) {
            if (!attrs.from) {
                return;
            } else if (!attrs.replace_id) {
                return this.handleOriginalOfCorrection(attrs);
            }

            const message = this.getCorrectedMessage(attrs);
            if (!message) {
                attrs['older_versions'] = {};
                if (attrs.msgid) attrs['correction_msgids'] = [attrs.msgid];
                return await this.createMessage(attrs);
            }

            if (message.hasStanzaIDOf(attrs)) {
                // We've already applied this correction
                return message;
            }
            const correction_ids = message.getCorrectionIDs(attrs);
            // A correction's stanza-ids are properties of the correction stanza
            // (XEP-0308 Business Rules), so they mustn't overwrite those of the message.
            // The passed in attrs may be used elsewhere (e.g. by MAM), so they're copied.
            attrs = { ...attrs };
            Object.keys(getStanzaIDsByJID(attrs)).forEach((by_jid) => delete attrs[`stanza_id ${by_jid}`]);

            const older_versions = message.get('older_versions') || {};
            // A live correction is always the latest. Its time is ours, while that of a delayed one is
            // the server's, so one sent within the difference between the clocks can be misplaced.
            const edited = message.get('edited');
            if (edited && attrs.is_delayed && attrs.time < edited) {
                // This is an older version, which has been corrected afterwards
                older_versions[attrs.time] = attrs['message'];
                message.save({ older_versions, ...correction_ids });
            } else {
                // This is a correction of an earlier message we already received
                if (Object.keys(older_versions).length) {
                    older_versions[message.get('edited')] = message.getMessageText();
                } else {
                    older_versions[message.get('time')] = message.getMessageText();
                }
                attrs = Object.assign(attrs, { older_versions, ...correction_ids });
                delete attrs['msgid']; // We want to keep the msgid of the original message
                delete attrs['id']; // Delete id, otherwise a new cache entry gets created
                attrs['time'] = message.get('time');
                message.save(attrs);
            }
            return message;
        }

        /**
         * If a correction of the message represented by the passed in attributes
         * was received before it, the correction was saved as a message of its own.
         * Turns that message into the corrected version of this one.
         * @param {MessageAttributes|MUCMessageAttributes} attrs - Attributes representing a received
         *  message which isn't a correction, as returned by {@link parseMessage}
         * @returns {BaseMessage|undefined} The corrected message, or `undefined` if not applicable.
         */
        handleOriginalOfCorrection(attrs) {
            const message = this.messages.models.find(
                (m) => m.get('replace_id') === attrs.msgid && m.get('time') > attrs.time && isFromSameSender(m, attrs),
            );
            if (!message) return;

            // Until now, the message had the stanza-ids of the correction it was saved from
            const stanza_ids = {};
            const correction_stanza_ids = { ...message.get('correction_stanza_ids') };
            for (const [by_jid, id] of Object.entries(getStanzaIDsByJID(attrs))) {
                const key = `stanza_id ${by_jid}`;
                const placeholder_id = message.get(key);
                if (placeholder_id) {
                    correction_stanza_ids[by_jid] = [placeholder_id, ...(correction_stanza_ids[by_jid] ?? [])];
                }
                stanza_ids[key] = id;
            }

            message.save({
                ...stanza_ids,
                correction_stanza_ids,
                msgid: attrs.msgid,
                older_versions: { ...message.get('older_versions'), [attrs.time]: attrs['message'] },
                time: attrs.time,
            });
            return message;
        }

        /**
         * Queue an incoming `chat` message stanza for processing.
         * @param {MessageAttributes} attrs - A promise which resolves to the message attributes
         */
        queueMessage(attrs) {
            this.msg_chain = (this.msg_chain || this.messages.fetched)
                .then(() => this.onMessage(attrs))
                .catch((e) => log.error(e));
            return this.msg_chain;
        }

        /**
         * @param {MessageAttributes} [_attrs]
         * @return {Promise<MessageAttributes>}
         */
        async getOutgoingMessageAttributes(_attrs) {
            throw new errors.MethodNotImplementedError('getOutgoingMessageAttributes is not implemented');
        }

        /**
         * Look up the message being replied to (XEP-0461). For groupchat the
         * `reply_to_id` is a XEP-0359 stanza_id; otherwise it's the origin_id or msgid.
         * @param {string} reply_to_id
         * @returns {BaseMessage|undefined}
         */
        getReferencedMessage(reply_to_id) {
            if (!reply_to_id) return undefined;

            if (this.get('message_type') === 'groupchat') {
                const muc_jid = this.get('jid');
                return this.messages.models.find((m) => m.get(`stanza_id ${muc_jid}`) === reply_to_id);
            }
            return this.messages.models.find(
                (m) => m.get('origin_id') === reply_to_id || m.get('msgid') === reply_to_id,
            );
        }

        /**
         * The message an outgoing one replies to (XEP-0461). A reply passed in
         * with `attrs` wins over the one chosen on the chat, which then stays
         * chosen. Otherwise the chosen one is used up, and cleared.
         * @param {MessageAttributes} [attrs]
         * @returns {Pick<MessageAttributes, 'reply_to_id'|'reply_to'>}
         */
        takeReplyAttributes(attrs) {
            if (attrs?.reply_to_id) return { reply_to_id: attrs.reply_to_id, reply_to: attrs.reply_to };

            const reply = { reply_to_id: this.get('reply_to_id'), reply_to: this.get('reply_to') };
            if (reply.reply_to_id) this.save({ reply_to_id: undefined, reply_to: undefined });
            return reply;
        }

        /**
         * XEP-0461 compatibility fallback. When sending a reply, prepend a
         * XEP-0393 `>`-quoted copy of the replied-to text to the body, so clients
         * that don't support structured replies still see the context.
         * @param {MessageAttributes} attrs
         * @returns {MessageAttributes}
         */
        addReplyFallback(attrs) {
            if (!attrs.reply_to_id || !attrs.body) return attrs;
            const replied = this.getReferencedMessage(attrs.reply_to_id);
            const quoted = replied?.getMessageText();
            if (!quoted) return attrs;

            // Truncate the quoted original (by code points, XEP-0426) so replying
            // to a long message doesn't prepend the whole thing to the body. Only
            // the quote is truncated — never the user's own reply text.
            const chars = [...quoted];
            const truncated =
                chars.length > REPLY_FALLBACK_QUOTE_LENGTH
                    ? chars.slice(0, REPLY_FALLBACK_QUOTE_LENGTH).join('') + '…'
                    : quoted;

            const quote =
                `> ${replied.getDisplayName()}:\n` +
                truncated
                    .split('\n')
                    .map((line) => `> ${line}`)
                    .join('\n') +
                '\n';
            attrs.body = quote + attrs.body;
            attrs.message = attrs.body;

            // References use UTF-16 offsets (match.index); shift by the same unit.
            if (attrs.references?.length) {
                const shift = quote.length;
                attrs.references = attrs.references.map((r) => ({
                    ...r,
                    begin: r.begin + shift,
                    end: r.end + shift,
                }));
            }

            // XEP-0426/0428 count fallback offsets in Unicode code points.
            attrs.fallback = { [Strophe.NS.REPLY]: { start: 0, end: [...quote].length } };
            return attrs;
        }

        /**
         * Responsible for sending off a text message inside an ongoing chat conversation.
         *
         * Without an authenticated session the message isn't sent, and the promise still
         * resolves: the message is kept in the conversation with `send_status` set to
         * `pending`, and is sent once the session is connected again (for a groupchat, once
         * it's entered again). Call {@link discardFailedMessage} to take it back before then.
         *
         * If the send fails for another reason, the promise rejects with the error, which has
         * a `code` that identifies the reason. The message is kept in the conversation with
         * `send_status` set to `failed` and `send_error_code` set to that code. Nothing
         * resends it on its own. Call {@link resendFailedMessage} or
         * {@link discardFailedMessage} to act on it.
         * @param {MessageAttributes} [attrs] - A map of attributes to be saved on the message
         * @param {Object} [options]
         * @param {BaseMessage} [options.replying_to] - A message of this conversation that this
         *  one replies to (XEP-0461). Defaults to the one chosen with the chat's `reply_to_id`.
         * @param {BaseMessage} [options.correcting] - One of our messages in this conversation
         *  that this one corrects (XEP-0308). Defaults to the one marked `correcting`.
         * @returns {Promise<BaseMessage>} The message, which was sent unless its
         *  `send_status` is `pending`.
         * @throws {Error} When the message could not be sent. Its `code` gives the reason.
         * @example
         *  const chat = api.chats.get('buddy1@example.org');
         *  try {
         *      await chat.sendMessage({'body': 'hello world'});
         *  } catch (e) {
         *      // e.code is set, for example 'no-omemo-devices'
         *  }
         */
        async sendMessage(attrs, { replying_to, correcting } = {}) {
            await api.emojis.initialize();

            // A room we lost with the connection can't post either, but its message is kept as a pending one.
            if (api.connection.authenticated() && !this.canPostMessages()) {
                log.warn('sendMessage was called but canPostMessages is false');
                return;
            }

            if (replying_to) {
                const reply_to_id = replying_to.getReferenceID();
                if (!reply_to_id) {
                    throw new Error("Can't reply to a groupchat message that has no stanza-id from the room");
                }
                attrs = { ...attrs, reply_to_id, reply_to: replying_to.get('from') };
            }
            if (correcting && (correcting.collection !== this.messages || !correcting.get('editable'))) {
                throw new Error("Can't correct a message that isn't an editable one of ours in this conversation");
            }

            attrs = await this.getOutgoingMessageAttributes(attrs);
            let message = correcting ?? this.messages.findWhere('correcting');
            if (message) {
                const older_versions = { ...message.get('older_versions') };
                const edited_time = message.get('edited') || message.get('time');
                older_versions[edited_time] = message.getMessageText();
                // A message that's failed or pending was never delivered, so there's nothing new to go back to.
                const before_correction = message.get('send_status')
                    ? message.get('before_correction')
                    : pick(message.attributes, CORRECTED_ATTRS);

                message.save({
                    ...['body', 'is_only_emojis', 'media_urls', 'references', 'is_encrypted'].reduce((obj, k) => {
                        if (Object.hasOwn(attrs, k)) obj[k] = attrs[k];
                        return obj;
                    }, {}),
                    ...{
                        before_correction,
                        correcting: false,
                        edited: new Date().toISOString(),
                        message: attrs.body,
                        ogp_metadata: [],
                        older_versions,
                        origin_id: u.getUniqueId(),
                        plaintext: attrs.is_encrypted ? attrs.message : undefined,
                        received: undefined,
                    },
                });
            } else {
                this.setEditable(attrs, new Date().toISOString());
                message = await this.createMessage(attrs);
            }

            // Not ahead of the pending messages that are on their way out.
            await this.#flush;
            await this.#sendStoredMessage(message);
            return message;
        }

        /**
         * Builds and sends the stanza for a stored message. Without a session the
         * message is kept as pending, to be sent by {@link sendPendingMessages}.
         * On another failure it's kept, marked as failed with the error's code,
         * and the error is re-thrown.
         * @param {BaseMessage} message
         */
        async #sendStoredMessage(message) {
            const was_pending = message.get('send_status') === 'pending';
            try {
                // Tests `authenticated` because `connected` is already true before SASL and
                // resource binding, when the server won't accept a message. The session can
                // also be lost during the build, and api.send then refuses the stanza.
                const stanza = api.connection.authenticated() && (await this.createMessageStanza(message));
                if (!stanza || !api.send(stanza)) {
                    throw new errors.CodedError('not-connected', 'Message not sent, there is no connection');
                }
                if (message.get('edited')) {
                    const msgid = (stanza.tree?.() ?? stanza).getAttribute('id');
                    message.save(message.getCorrectionIDs({ msgid }));
                }
            } catch (e) {
                const { code, iq, can_send_unencrypted } =
                    /** @type {{code?: string, iq?: Element, can_send_unencrypted?: boolean}} */ (e);
                // Whatever the build failed with, without a session it's sent later.
                if (code === 'not-connected' || !api.connection.authenticated()) {
                    if (!was_pending) message.save({ send_status: 'pending' });
                    return;
                }
                // The sender of a failed IQ is the JID that the reason names.
                message.save({
                    send_status: 'failed',
                    send_error_code: code ?? 'send-failed',
                    send_error_from: iq?.getAttribute('from') ?? undefined,
                    send_can_send_unencrypted: can_send_unencrypted === true,
                });
                log.error(e);
                throw e;
            }

            if (was_pending) {
                // The time of a pending message is the time it was sent, as others see it.
                const sent = { [message.get('before_correction') ? 'edited' : 'time']: new Date().toISOString() };
                // Stored before the next one is sent, for another tab to see that this one is.
                await message.save(
                    { ...sent, send_status: undefined, before_correction: undefined },
                    { promise: true },
                );
                this.messages.sort();
            } else if (message.get('before_correction')) {
                message.save({ before_correction: undefined });
            }
            /**
             * Triggered when a message has been sent out. For a message that was
             * pending, that's when it was actually sent.
             * @event _converse#sendMessage
             * @type {Record<string, any>}
             * @param {Record<string, any>} data
             * @property {(ChatBox|MUC)} data.chatbox
             * @property {(BaseMessage)} data.message
             */
            api.trigger('sendMessage', { chatbox: this, message });
        }

        /**
         * Whether the messages that wait for a session can be sent.
         * @returns {boolean}
         */
        canSendPendingMessages() {
            return api.connection.authenticated();
        }

        /** @type {Promise<void>|undefined} */
        #flush;

        /**
         * Sends the pending messages and retractions of this conversation, one at
         * a time and in the order of the history. Called when the session is
         * connected again. What can't be sent yet stays pending.
         * @returns {Promise<void>}
         */
        sendPendingMessages() {
            this.#flush = (this.#flush ?? Promise.resolve())
                .then(() => this.#sendPendingMessages())
                .catch((e) => log.error(e));
            return this.#flush;
        }

        async #sendPendingMessages() {
            await this.messages.fetched;
            if (!this.canSendPendingMessages() || !this.messages.models.some((m) => isPending(m.attributes))) return;

            // Tabs of one account share the stored messages, and see the session come up together.
            await withLock(`${this.getMessagesCacheKey()}-pending`, async () => {
                for (const message of this.messages.models.filter((m) => isPending(m.attributes))) {
                    if (!this.canSendPendingMessages()) return;

                    const stored = await readStored(message);
                    if (!message.collection) {
                        // Discarded while we waited.
                    } else if (!stored) {
                        // Another tab discarded it. Only this tab's copy is left to let go of.
                        this.messages.remove(message);
                    } else if (!isPending(stored)) {
                        // Another tab sent it.
                        message.set({ ...stored, send_status: undefined, retraction_pending: undefined });
                    } else if (message.get('retraction_pending')) {
                        await this.sendPendingRetraction(message);
                    } else {
                        // A failure is kept with the message, and doesn't hold up the others.
                        await this.#sendStoredMessage(message).catch(() => {});
                    }
                }
            });
        }

        /**
         * Sends a failed message again. Only a call from the client resends a failed
         * message, nothing resends it on its own. Without a session it becomes
         * pending instead. The `attrs` apply to this attempt only: they are
         * saved before the send and restored if it fails again. A failed attempt keeps
         * its own failure, not the earlier one, since that's the one the user hasn't seen.
         * @param {BaseMessage} message - A message whose `send_status` is `failed`.
         * @param {Record<string, any>} [attrs] - Attributes to apply to this attempt.
         * @returns {Promise<BaseMessage>}
         */
        async resendFailedMessage(message, attrs = {}) {
            if (message.get('send_status') !== 'failed') {
                throw new Error('Only a failed message can be sent again');
            }
            this.#clearSendFailure(message);
            const previous = Object.fromEntries(Object.keys(attrs).map((key) => [key, message.get(key)]));
            message.save(attrs);
            try {
                await this.#sendStoredMessage(message);
            } catch (e) {
                message.save(previous);
                throw e;
            }
            return message;
        }

        /**
         * Removes a failed or pending message from the history. A correction goes back
         * to the version that was delivered instead, since that one still exists for others.
         * @param {BaseMessage} message
         */
        discardFailedMessage(message) {
            if (!message.get('send_status')) return;

            const before_correction = message.get('before_correction');
            if (before_correction) {
                this.#clearSendFailure(message);
                // By name, so that what the correction added and the original lacked is cleared too.
                const restored = Object.fromEntries(CORRECTED_ATTRS.map((k) => [k, before_correction[k]]));
                message.save({ ...restored, before_correction: undefined });
            } else {
                message.destroy();
            }
        }

        /**
         * Clears the send status from a message, so that a new attempt can record its own.
         * @param {BaseMessage} message
         */
        #clearSendFailure(message) {
            message.save({
                send_status: undefined,
                send_error_code: undefined,
                send_error_from: undefined,
                send_can_send_unencrypted: undefined,
            });
        }

        /**
         * Takes back a message that nobody has received, because it failed or is
         * still pending, in place of retracting it.
         * @param {BaseMessage} message
         * @returns {boolean} Whether that's all there was to retract. A correction
         *  only goes back to the version that was delivered, which is still to be retracted.
         */
        discardIfUnsent(message) {
            if (!message.get('send_status')) return false;

            this.discardFailedMessage(message);
            return !message.collection;
        }

        /**
         * Retract one of your messages in this chat. Without a session the message
         * is shown as retracted, with `retraction_pending` set, and the retraction is
         * sent once the session is connected again. A message that's itself still
         * pending is removed instead.
         * @param {BaseMessage} message - The message which we're retracting.
         */
        retractOwnMessage(message) {
            if (this.discardIfUnsent(message)) return;

            const retraction_id = u.getUniqueId();
            const sent = sendRetractionMessage(this.get('jid'), message, retraction_id);
            message.save({
                'retracted': new Date().toISOString(),
                'retracted_id': message.get('origin_id'),
                'retraction_id': retraction_id,
                // A pending retraction has to outlive the timer, to be sent.
                'is_ephemeral': sent,
                'retraction_pending': sent ? undefined : true,
                'editable': false,
            });
        }

        /**
         * Sends the retraction of a message that was retracted without a session.
         * @param {BaseMessage} message
         */
        async sendPendingRetraction(message) {
            if (sendRetractionMessage(this.get('jid'), message, message.get('retraction_id'))) {
                await message.save({ retraction_pending: undefined, is_ephemeral: true }, { promise: true });
            }
        }

        /**
         * Upload files via XEP-0363 and send them out as messages.
         * Resolves once a message has been created for each file, or to `[]` if
         * the server has no upload service. Each message's `upload` attribute is
         * set to `SUCCESS` or `FAILURE` once its upload has finished. A file
         * which is empty, unreadable (e.g. a directory) or too large gets an
         * ephemeral error message instead, whose `upload` is already `FAILURE`
         * and whose `message` explains why.
         * @param {File[]|FileList} files
         * @returns {Promise<BaseMessage[]>}
         */
        async sendFiles(files) {
            const { __, session } = _converse;
            const result = await api.disco.features.get(Strophe.NS.HTTPUPLOAD, session.get('domain'));
            const item = result.pop();
            if (!item) {
                this.createMessage({
                    message: __('Sorry, looks like file upload is not supported by your server.'),
                    type: 'error',
                    is_ephemeral: true,
                });
                return [];
            }
            const data = item.dataforms
                .where({ 'FORM_TYPE': { 'value': Strophe.NS.HTTPUPLOAD, 'type': 'hidden' } })
                .pop();
            const max_file_size = parseInt((data?.attributes || {})['max-file-size']?.value, 10);
            const slot_request_url = item?.id;

            if (!slot_request_url) {
                this.createMessage({
                    message: __('Sorry, looks like file upload is not supported by your server.'),
                    type: 'error',
                    is_ephemeral: true,
                });
                return [];
            }
            const messages = Array.from(files).map(async (file) => {
                if (!(await isUploadableFile(file))) {
                    return this.createMessage({
                        message: file.size
                            ? __(
                                  'Sorry, %1$s could not be uploaded, because it is a folder or could not be read.',
                                  file.name,
                              )
                            : __('Sorry, %1$s could not be uploaded, because it is empty.', file.name),
                        type: 'error',
                        is_ephemeral: true,
                        upload: constants.FAILURE,
                    });
                }

                /**
                 * *Hook* which allows plugins to transform files before they'll be
                 * uploaded. The main use-case is to encrypt the files.
                 * @event _converse#beforeFileUpload
                 * @param {ChatBox|MUC} chat - The chat from which this file will be uploaded.
                 * @param {File} file - The file that will be uploaded
                 */
                file = await api.hook('beforeFileUpload', this, file);

                if (!isNaN(max_file_size) && file.size > max_file_size) {
                    const size = filesize(max_file_size);
                    const message = Array.isArray(size)
                        ? __('The size of your file, %1$s, exceeds the maximum allowed by your server.', file.name)
                        : __(
                              'The size of your file, %1$s, exceeds the maximum allowed by your server, which is %2$s.',
                              file.name,
                              size,
                          );
                    return this.createMessage({
                        message,
                        type: 'error',
                        is_ephemeral: true,
                        upload: constants.FAILURE,
                    });
                } else {
                    const initial_attrs = await this.getOutgoingMessageAttributes();
                    const attrs = Object.assign(initial_attrs, {
                        'file': true,
                        'progress': 0,
                        'slot_request_url': slot_request_url,
                    });
                    this.setEditable(attrs, new Date().toISOString());
                    const message = await this.createMessage(attrs, { 'silent': true });
                    message.file = file;
                    this.messages.trigger('add', message);
                    message.getRequestSlotURL();
                    return message;
                }
            });
            return Promise.all(messages);
        }

        /**
         * Responsible for setting the editable attribute of messages.
         * If api.settings.get('allow_message_corrections') is "last", then only the last
         * message sent from me will be editable. If set to "all" all messages
         * will be editable. Otherwise no messages will be editable.
         * @param {Record<string, any>} attrs An object containing message attributes.
         * @param {String} send_time - time when the message was sent
         */
        setEditable(attrs, send_time) {
            if (attrs.is_headline || u.isEmptyMessage(attrs) || attrs.sender !== 'me') {
                return;
            }
            if (api.settings.get('allow_message_corrections') === 'all') {
                attrs.editable = !(attrs.file || attrs.retracted || 'oob_url' in attrs);
            } else if (api.settings.get('allow_message_corrections') === 'last' && send_time > this.get('time_sent')) {
                this.set({ 'time_sent': send_time });
                this.messages.findWhere({ 'editable': true })?.save({ 'editable': false });
                attrs.editable = !(attrs.file || attrs.retracted || 'oob_url' in attrs);
            }
        }

        /**
         * Mutator for setting the chat state of this chat session.
         * Handles clearing of any chat state notification timeouts and
         * setting new ones if necessary.
         * Timeouts are set when the  state being set is COMPOSING or PAUSED.
         * After the timeout, COMPOSING will become PAUSED and PAUSED will become INACTIVE.
         * See XEP-0085 Chat State Notifications.
         * @param {string} state - The chat state (consts ACTIVE, COMPOSING, PAUSED, INACTIVE, GONE)
         * @param {Record<string, any>} [options]
         */
        setChatState(state, options) {
            if (this.chat_state_timeout !== undefined) {
                clearTimeout(this.chat_state_timeout);
                delete this.chat_state_timeout;
            }
            if (state === constants.COMPOSING) {
                this.chat_state_timeout = setTimeout(
                    this.setChatState.bind(this),
                    _converse.TIMEOUTS.PAUSED,
                    constants.PAUSED,
                );
            } else if (state === constants.PAUSED) {
                this.chat_state_timeout = setTimeout(
                    this.setChatState.bind(this),
                    _converse.TIMEOUTS.INACTIVE,
                    constants.INACTIVE,
                );
            }
            this.set('chat_state', state, options);
            return this;
        }

        /**
         * @param {BaseMessage} message
         */
        onMessageAdded(message) {
            if (
                api.settings.get('prune_messages_above') &&
                (api.settings.get('pruning_behavior') === 'scrolled' || !this.ui.get('scrolled')) &&
                !u.isEmptyMessage(message)
            ) {
                this.debouncedPruneHistory();
            }
        }

        /**
         * @param {BaseMessage} message
         */
        async onMessageUploadChanged(message) {
            if (message.get('upload') === constants.SUCCESS) {
                const attrs = /** @type {MessageAttributes} */ ({
                    'body': message.get('body'),
                    'spoiler_hint': message.get('spoiler_hint'),
                    'oob_url': message.get('oob_url'),
                });
                // A failed send stays in the history as a failed message, so the upload placeholder goes either way.
                await this.sendMessage(attrs).catch((e) => log.error(e));
                message.destroy();
            }
        }

        /**
         * @param {BaseMessage} message
         */
        onMessageCorrecting(message) {
            if (message.get('correcting')) {
                this.save({ correcting: message.get('id'), draft: u.prefixMentions(message) });
            } else {
                this.save({ correcting: undefined, draft: undefined });
            }
        }

        onScrolledChanged() {
            if (!this.ui.get('scrolled')) {
                this.clearUnreadMsgCounter();
                this.pruneHistoryWhenScrolledDown();
            }
        }

        pruneHistoryWhenScrolledDown() {
            if (
                api.settings.get('prune_messages_above') &&
                api.settings.get('pruning_behavior') === 'unscrolled' &&
                !this.ui.get('scrolled')
            ) {
                this.debouncedPruneHistory();
            }
        }

        /**
         * @param {MessageAttributes} attrs
         * @returns {Promise<boolean>}
         */
        shouldShowErrorMessage(attrs) {
            const msg = this.getMessageReferencedByError(attrs);
            if (!msg && attrs.chat_state) {
                // If the error refers to a message not included in our store,
                // and it has a chat state tag, we assume that this was a
                // CSI message (which we don't store).
                // See https://github.com/conversejs/converse.js/issues/1317
                return;
            }
            // Gets overridden
            // Return promise because subclasses need to return promises
            return Promise.resolve(true);
        }

        /**
         * @param {Object} [options]
         * @param {boolean} [options.keep_pending] - Whether to keep the messages and
         *  retractions that are still to be sent.
         */
        async clearMessages({ keep_pending = false } = {}) {
            const pending = keep_pending
                ? this.messages.models.map((m) => ({ ...m.attributes })).filter(isPending)
                : [];
            try {
                await this.messages.clearStore();
            } catch (e) {
                this.messages.trigger('reset');
                log.error(e);
            } finally {
                // No point in fetching messages from the cache if it's been cleared.
                // Make sure to resolve the fetched promise to avoid freezes.
                this.messages.fetched.resolve();
            }
            pending.forEach((attrs) => this.messages.create(attrs));
        }

        editEarlierMessage() {
            let message;
            let idx = this.messages.findLastIndex('correcting');
            if (idx >= 0) {
                this.messages.at(idx).save('correcting', false);
                while (idx > 0) {
                    idx -= 1;
                    const candidate = this.messages.at(idx);
                    if (candidate.get('editable')) {
                        message = candidate;
                        break;
                    }
                }
            }
            message =
                message ||
                this.messages
                    .filter({ sender: 'me' })
                    .reverse()
                    .find(/** @param {BaseMessage} m */ (m) => m.get('editable'));

            message?.save('correcting', true);
        }

        editLaterMessage() {
            let message;
            let idx = this.messages.findLastIndex('correcting');
            if (idx >= 0) {
                this.messages.at(idx).save('correcting', false);
                while (idx < this.messages.length - 1) {
                    idx += 1;
                    const candidate = this.messages.at(idx);
                    if (candidate.get('editable')) {
                        message = candidate;
                        message.save('correcting', true);
                        break;
                    }
                }
            }
            return message;
        }

        /**
         * Used by sub-classes to indicate whether a message is a chat
         * message, as opposed to error or info messages.
         * @param {BaseMessage} _message
         * @returns {boolean}
         */
        isChatMessage(_message) {
            throw new errors.MethodNotImplementedError();
        }

        /** @returns {BaseMessage} */
        getOldestMessage() {
            for (let i = 0; i < this.messages.length; i++) {
                const message = this.messages.at(i);
                if (this.isChatMessage(message)) {
                    return message;
                }
            }
        }

        /** @returns {BaseMessage} */
        getMostRecentMessage() {
            for (let i = this.messages.length - 1; i >= 0; i--) {
                const message = this.messages.at(i);
                if (this.isChatMessage(message)) {
                    return message;
                }
            }
        }

        /**
         * Given an error `<message>` stanza's attributes, find the saved message model which is
         * referenced by that error.
         * @param {Record<string, any>} attrs
         */
        getMessageReferencedByError(attrs) {
            if (attrs.msgid) {
                return this.messages.models.find(
                    /** @param {BaseMessage} m */ (m) =>
                        [m.get('msgid'), m.get('retraction_id'), m.get('origin_id')].includes(attrs.msgid),
                );
            } else if (attrs.reaction_to_id) {
                return this.messages.models.find(
                    /** @param {BaseMessage} m */ (m) =>
                        [m.get('msgid'), m.get('origin_id')].includes(attrs.reaction_to_id),
                );
            }
        }

        /**
         * Looks whether we already have a retraction for this
         * incoming message. If so, it's considered "dangling" because it
         * probably hasn't been applied to anything yet, given that the
         * relevant message is only coming in now.
         * @param {Record<string, any>} attrs - Attributes representing a received
         *  message, as returned by {@link parseMessage}
         * @returns {BaseMessage|null}
         */
        findDanglingRetraction(attrs) {
            if (!attrs.origin_id || !this.messages.length) {
                return null;
            }
            // Only look for dangling retractions if there are newer
            // messages than this one, since retractions come after.
            if (this.messages.last().get('time') > attrs.time) {
                // Search from latest backwards
                const messages = Array.from(this.messages.models);
                messages.reverse();
                return messages.find(
                    ({ attributes }) =>
                        attributes.retracted_id === attrs.origin_id &&
                        attributes.from === attrs.from &&
                        !attributes.moderated_by,
                );
            }
            return null;
        }

        /**
         * Returns an already cached message (if it exists) based on the
         * passed in attributes map.
         *
         * @fires getDuplicateMessageQueries
         * @param {MessageAttributes|MUCMessageAttributes} attrs - Attributes representing a received
         *  message, as returned by {@link parseMessage}
         * @returns {Promise<BaseMessage|undefined>}
         */
        async getDuplicateMessage(attrs) {
            /**
             * Hook to let plugins contribute additional query objects.
             * Each query object is a plain `{ attribute: value }` map;
             * a message matches if every key in the object equals the corresponding
             * attribute on the stored model. The built-in queries cover stanza_id,
             * origin_id, and body deduplication; plugins add their own criteria.
             */
            const extra_queries = await api.hook('getDuplicateMessageQueries', this, [], attrs);

            const queries = [
                ...this.getStanzaIdQueryAttrs(attrs),
                this.getOriginIdQueryAttrs(attrs),
                this.getMessageBodyQueryAttrs(attrs),
                ...extra_queries,
            ].filter((s) => s);

            return this.messages.models.find(
                /** @param {BaseMessage} m */
                (m) =>
                    queries.find((q) => Object.keys(q).every((k) => m.get(k) === q[k])) ||
                    this.isCorrectionOf(attrs, m) ||
                    isKnownVersion(m, attrs),
            );
        }

        /**
         * Whether the passed in attributes are those of a XEP-0308 correction
         * which was already applied to the given message, based on its stanza-ids.
         * @param {MessageAttributes|MUCMessageAttributes} attrs - Attributes representing a received message
         * @param {BaseMessage} message
         * @returns {boolean}
         */
        isCorrectionOf(attrs, message) {
            // The collection also holds models which aren't messages, e.g. MAM placeholders
            return !!attrs.replace_id && !!message.hasStanzaIDOf?.(attrs);
        }

        /**
         * @param {Record<string, any>} attrs - Attributes representing a received
         */
        getOriginIdQueryAttrs(attrs) {
            return attrs.origin_id && { origin_id: attrs.origin_id, from: attrs.from };
        }

        /**
         * @param {Record<string, any>} attrs - Attributes representing a received
         */
        getStanzaIdQueryAttrs(attrs) {
            const keys = Object.keys(attrs).filter((k) => k.startsWith('stanza_id '));
            return keys.map((key) => {
                const by_jid = key.replace(/^stanza_id /, '');
                const query = {};
                query[`stanza_id ${by_jid}`] = attrs[key];
                return query;
            });
        }

        /**
         * @param {Record<string, any>} attrs - Attributes representing a received
         */
        getMessageBodyQueryAttrs(attrs) {
            if (attrs.msgid) {
                const query = {
                    from: attrs.from,
                    msgid: attrs.msgid,
                };
                if (!attrs.is_encrypted && !attrs.fallback && attrs.body) {
                    // Skip body matching for encrypted messages (body is ciphertext /
                    // EME fallback, not the plaintext) and for messages with a XEP-0428
                    // <fallback> body marker (body includes display-only content such as
                    // quoted text or reaction emoji — msgid + from is sufficient for
                    // identity in those cases).
                    query['body'] = attrs.body;
                }
                return query;
            }
        }

        /**
         * Given the passed in message object, send a XEP-0333 chat marker.
         * @param {BaseMessage} msg
         * @param {('received'|'displayed'|'acknowledged')} [type='displayed']
         * @param {boolean} [force=false] - Whether a marker should be sent for the
         *  message, even if it didn't include a `markable` element.
         */
        async sendMarkerForMessage(msg, type = 'displayed', force = false) {
            if (!msg || msg?.get('type') === 'groupchat' || !api.settings.get('send_chat_markers').includes(type)) {
                return;
            }

            // Don't send chat markers to contacts that are not subscribed
            // to our presence.
            const contact = await api.contacts.get(this.get('jid'));
            const subscription = contact?.get('subscription');
            if (!contact || subscription === 'none' || subscription === 'to') {
                return;
            }

            if (msg?.get('is_markable') || force) {
                const from_jid = Strophe.getBareJidFromJid(msg.get('from'));
                sendMarker(from_jid, msg.get('msgid'), type, msg.get('type'));
            }
        }

        /**
         * Given a newly received {@link BaseMessage} instance,
         * update the unread counter if necessary.
         * @param {BaseMessage} message
         */
        handleUnreadMessage(message) {
            if (!message?.get('body')) {
                return;
            }

            if (isNewMessage(message)) {
                if (message.get('sender') === 'me') {
                    // We remove the "scrolled" flag so that the chat area
                    // gets scrolled down. We always want to scroll down
                    // when the user writes a message as opposed to when a
                    // message is received.
                    this.ui.set('scrolled', false);
                } else if (this.isHidden()) {
                    this.incrementUnreadMsgsCounter(message);
                } else {
                    this.sendMarkerForMessage(message);
                }
            }
        }

        /**
         * @param {BaseMessage} message
         * @param {MessageAttributes} attrs
         */
        async getErrorAttributesForMessage(message, attrs) {
            const { __ } = _converse;
            const new_attrs = {
                editable: false,
                error: attrs.error,
                error_condition: attrs.error_condition,
                error_text: attrs.error_text,
                error_type: attrs.error_type,
                is_error: true,
            };
            if (attrs.msgid === message.get('retraction_id')) {
                // The error message refers to a retraction
                new_attrs.retraction_id = undefined;
                if (!attrs.error) {
                    if (attrs.error_condition === 'forbidden') {
                        new_attrs.error = __("You're not allowed to retract your message.");
                    } else {
                        new_attrs.error = __('Sorry, an error occurred while trying to retract your message.');
                    }
                }
            } else if (!attrs.error) {
                if (attrs.error_condition === 'forbidden') {
                    new_attrs.error = __("You're not allowed to send a message.");
                } else {
                    new_attrs.error = __('Sorry, an error occurred while trying to send your message.');
                }
            }
            /**
             * *Hook* which allows plugins to add application-specific attributes
             * @event _converse#getErrorAttributesForMessage
             * @param {BaseMessage} message - The message context
             * @param {Record<string, any>} new_attrs - The newly created error attributes
             * @param {Record<string, any>} attrs - The original stanza attributes
             */
            return await api.hook('getErrorAttributesForMessage', message, new_attrs, attrs);
        }

        /**
         * @param {Element} stanza
         */
        async handleErrorMessageStanza(stanza) {
            const attrs_or_error = await parseMessage(stanza);
            if (u.isErrorObject(attrs_or_error)) {
                const { stanza, message } = /** @type {errors.StanzaParseError} */ (attrs_or_error);
                if (stanza) log.error(stanza);
                return log.error(message);
            }

            const attrs = /** @type {MessageAttributes} */ (attrs_or_error);
            if (!(await this.shouldShowErrorMessage(attrs))) {
                return;
            }

            const message = this.getMessageReferencedByError(attrs);
            if (message) {
                const new_attrs = await this.getErrorAttributesForMessage(message, attrs);
                message.save(new_attrs);
            } else {
                this.createMessage(attrs);
            }
        }

        /**
         * @param {BaseMessage} message
         */
        incrementUnreadMsgsCounter(message) {
            this.save({
                num_unread: this.get('num_unread') + 1,
                ...(this.get('num_unread') === 0 ? { first_unread_id: message.get('id') } : null),
            });
        }

        clearUnreadMsgCounter() {
            if (this.get('num_unread') > 0) {
                this.sendMarkerForMessage(this.messages.last());
                u.safeSave(this, { num_unread: 0 });
            }
        }

        /**
         * Handles message retraction based on the passed in attributes.
         * @param {MessageAttributes} attrs - Attributes representing a received
         *  message, as returned by {@link parseMessage}
         * @returns {Promise<Boolean>} Returns `true` or `false` depending on
         *  whether a message was retracted or not.
         */
        async handleRetraction(attrs) {
            const RETRACTION_ATTRIBUTES = ['retracted', 'retracted_id', 'editable'];
            if (attrs.retracted) {
                if (attrs.is_tombstone) return false;

                for (const m of this.messages.models) {
                    if (m.get('from') !== attrs.from) continue;
                    if (m.get('origin_id') === attrs.retracted_id || m.get('msgid') === attrs.retracted_id) {
                        m.save(pick(attrs, RETRACTION_ATTRIBUTES));
                        return true;
                    }
                }

                attrs['dangling_retraction'] = true;
                await this.createMessage(attrs);
                return true;
            } else {
                // Check if we have dangling retraction
                const message = this.findDanglingRetraction(attrs);
                if (message) {
                    const retraction_attrs = pick(message.attributes, RETRACTION_ATTRIBUTES);
                    const new_attrs = Object.assign({ dangling_retraction: false }, attrs, retraction_attrs);
                    delete new_attrs['id']; // Delete id, otherwise a new cache entry gets created
                    message.save(new_attrs);
                    return true;
                }
            }
            return false;
        }

        /**
         * @param {MessageAttributes} attrs
         */
        handleReceipt(attrs) {
            if (attrs.sender === 'them') {
                if (attrs.is_valid_receipt_request) {
                    sendReceiptStanza(attrs.from, attrs.msgid);
                } else if (attrs.receipt_id) {
                    const message = this.messages.findWhere({ 'msgid': attrs.receipt_id });
                    if (message && !message.get('received')) {
                        message.save({ 'received': new Date().toISOString() });
                    }
                    return true;
                }
            }
            return false;
        }

        /**
         * Given a {@link BaseMessage} return the XML stanza that represents it.
         * @method ChatBox#createMessageStanza
         * @param {BaseMessage} message - The message object
         */
        async createMessageStanza(message) {
            const {
                body,
                edited,
                is_encrypted,
                is_spoiler,
                msgid,
                oob_url,
                origin_id,
                references,
                reply_to_id,
                reply_to,
                spoiler_hint,
                type,
            } = message.attributes;
            const reply_fallback = message.get('fallback')?.[Strophe.NS.REPLY];

            const stanza = stx`
                <message xmlns="jabber:client"
                        from="${message.get('type') === 'groupchat' ? api.connection.get().jid : message.get('from')}"
                        to="${message.get('to') || this.get('jid')}"
                        type="${this.get('message_type')}"
                        id="${(edited && u.getUniqueId()) || msgid}">
                    ${body ? stx`<body>${body}</body>` : ''}
                    ${!is_encrypted ? stx`<active xmlns="${Strophe.NS.CHATSTATES}"/>` : ''}
                    ${type === 'chat' ? stx`<request xmlns="${Strophe.NS.RECEIPTS}"></request>` : ''}
                    ${!is_encrypted && oob_url ? stx`<x xmlns="${Strophe.NS.OUTOFBAND}"><url>${oob_url}</url></x>` : ''}
                    ${!is_encrypted && is_spoiler ? stx`<spoiler xmlns="${Strophe.NS.SPOILER}">${spoiler_hint ?? ''}</spoiler>` : ''}
                    ${
                        !is_encrypted
                            ? references?.map(
                                  (ref) => stx`<reference xmlns="${Strophe.NS.REFERENCE}"
                                                begin="${ref.begin}"
                                                end="${ref.end}"
                                                type="${ref.type}"
                                                uri="${ref.uri}"></reference>`,
                              )
                            : ''
                    }
                    ${!is_encrypted && reply_to_id ? stx`<reply xmlns="${Strophe.NS.REPLY}" id="${reply_to_id}" to="${reply_to || ''}"></reply>` : ''}
                    ${
                        !is_encrypted && reply_to_id && reply_fallback
                            ? stx`<fallback xmlns="${Strophe.NS.FALLBACK}" for="${Strophe.NS.REPLY}">
                                    <body start="${reply_fallback.start}" end="${reply_fallback.end}"/>
                                </fallback>`
                            : ''
                    }
                    ${edited ? stx`<replace xmlns="${Strophe.NS.MESSAGE_CORRECT}" id="${msgid}"></replace>` : ''}
                    ${origin_id ? stx`<origin-id xmlns="${Strophe.NS.SID}" id="${origin_id}"></origin-id>` : ''}
                </message>`;

            /**
             * *Hook* which allows plugins to update an outgoing message stanza
             * @event _converse#createMessageStanza
             * @param {ChatBox|MUC} chat - The chat from which this message stanza is being sent.
             * @param {import('./types').MessageAndStanza} data - BaseMessage data
             */
            const data = await api.hook('createMessageStanza', this, { message, stanza });
            return data.stanza;
        }

        /**
         * Prunes the message history to ensure it does not exceed the maximum
         * number of messages specified in the settings.
         */
        pruneHistory() {
            const max_history = api.settings.get('prune_messages_above');
            if (max_history && typeof max_history === 'number') {
                if (this.messages.length > max_history) {
                    const non_empty_messages = this.messages.filter((m) => !u.isEmptyMessage(m));
                    if (non_empty_messages.length > max_history) {
                        while (non_empty_messages.length > max_history) {
                            non_empty_messages.shift().destroy();
                        }
                        /**
                         * Triggered once the message history has been pruned, i.e.
                         * once older messages have been removed to keep the
                         * number of messages below the value set in `prune_messages_above`.
                         */
                        this.trigger('historyPruned');
                    }
                }
            }
        }
        debouncedPruneHistory = debounce(() => this.pruneHistory(), 500, { maxWait: 2000 });

        isScrolledUp() {
            return this.ui.get('scrolled');
        }

        /**
         * Indicates whether the chat is hidden and therefore
         * whether a newly received message will be visible to the user or not.
         * @returns {boolean}
         */
        isHidden() {
            return this.get('hidden') || this.isScrolledUp() || isAppHidden();
        }
    };
}
