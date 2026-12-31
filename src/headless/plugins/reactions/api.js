import converse from '../../shared/api/public.js';
import api from '../../shared/api/index.js';
import { buildReactionFallbackBody } from './fallback.js';
import { getOwnReactionJID } from './utils.js';

const { Strophe, stx, u } = converse.env;

/**
 * Per message with reactions still being sent: our last set that others
 * know of, and the set of the newest call.
 * @type {WeakMap<import('../../shared/message').default, {sent: string[], newest: string[]}>}
 */
const pending_reactions = new WeakMap();

export default {
    /**
     * @namespace _converse.api.reactions
     * @memberOf _converse.api
     */
    reactions: {
        /**
         * Sets our reactions to a message (XEP-0444), replacing those we gave
         * it before. XEP-0444 has no "add one": each reaction stanza carries
         * the sender's whole set, so an empty set withdraws them all.
         *
         * The message's `reactions` are updated straight away. When the chat
         * is OMEMO-encrypted the reactions go through OMEMO, and if that send
         * fails we go back to the last set that was sent, unless they've changed
         * again since. The error is re-thrown, with the `code` that
         * `api.omemo.send` gave it. Nothing tells the user, so the caller should
         * report the rejection. Otherwise the stanza is sent as is, and one that
         * bounces is rolled back by the `getErrorAttributesForMessage` hook.
         * Without an authenticated session nothing is sent, and the update is
         * rolled back as well.
         *
         * @method _converse.api.reactions.send
         * @param {import('../../shared/message').default} message - The message reacted to
         * @param {string[]} emojis - Our whole set of reactions to it, as unicode emojis
         * @returns {Promise<void>}
         */
        async send(message, emojis) {
            /** @type {import('../../shared/types').ChatBoxOrMUC} */
            const chatbox = message.collection.chatbox;
            const to_jid = chatbox.get('jid');
            const type = chatbox.get('type') === 'chatroom' ? 'groupchat' : 'chat';
            // A MUC message without a stanza-id from the MUC can only be referred to by its own id.
            const msg_id = message.getReferenceID() || message.get('msgid');

            const my_jid = getOwnReactionJID(chatbox);
            const previous = [...(message.get('reactions')?.[my_jid] || [])];
            setOwnReactions(message, my_jid, emojis);

            const newest = [...emojis]; // A copy, so that it identifies this call
            const pending = pending_reactions.get(message) ?? { sent: previous, newest: previous };
            // Changed by something else than a send, for example by another device of ours
            if (!isSameSet(previous, pending.newest)) pending.sent = previous;
            pending.newest = newest;
            pending_reactions.set(message, pending);

            const rollBack = () => {
                const current = message.get('reactions')?.[my_jid] || [];
                // The message is gone if the user has logged out meanwhile.
                if (message.collection && pending.newest === newest && isSameSet(current, newest)) {
                    setOwnReactions(message, my_jid, pending.sent);
                }
            };

            try {
                // Reactions are body-coupled metadata: when the chat is OMEMO-encrypted we
                // must not leak them in cleartext, so route them through OMEMO.
                let is_encrypted = chatbox.get('omemo_active');
                if (!is_encrypted) {
                    // There's no `api.omemo` if that plugin isn't loaded.
                    is_encrypted = await api.omemo?.isRequired(chatbox);
                    // A newer call carries our whole set, and mustn't be followed by this older one.
                    if (pending.newest !== newest) return;
                }

                if (is_encrypted) {
                    await sendEncryptedReaction(chatbox, message, msg_id, emojis);
                    pending.sent = newest;
                } else {
                    const sent = api.send(stx`
                        <message to="${to_jid}" type="${type}" id="${u.getUniqueId('reaction')}" xmlns="jabber:client">
                            <reactions xmlns="${Strophe.NS.REACTIONS}" id="${msg_id}">
                                ${emojis.map((reaction) => stx`<reaction>${reaction}</reaction>`)}
                            </reactions>
                            <store xmlns="${Strophe.NS.HINTS}"/>
                        </message>
                    `);
                    // Nobody will see it, so we don't show it either.
                    if (sent) pending.sent = newest;
                    else rollBack();
                }
            } catch (e) {
                rollBack();
                throw e;
            } finally {
                if (pending.newest === newest) pending_reactions.delete(message);
            }
        },
    },
};

/**
 * @param {string[]} a
 * @param {string[]} b
 */
function isSameSet(a, b) {
    return a.length === b.length && a.every((emoji) => b.includes(emoji));
}

/**
 * Stores our reactions on a message, under the key the server will echo them
 * back with (see {@link getOwnReactionJID}).
 * @param {import('../../shared/message').default} message
 * @param {string} my_jid
 * @param {string[]} emojis - Empty to remove ours
 */
function setOwnReactions(message, my_jid, emojis) {
    const reactions = { ...(message.get('reactions') || {}) };
    if (emojis.length === 0) {
        delete reactions[my_jid];
    } else {
        reactions[my_jid] = emojis;
    }
    message.save({ reactions });
}

/**
 * Send a XEP-0444 reaction encrypted via OMEMO.
 *
 * The structured `<reactions>` element travels encrypted inside the omemo:2 SCE
 * `<content>`; the body — a quote of the reacted-to message plus the emoji(s)
 * (see {@link buildReactionFallbackBody}) — doubles as the fallback for
 * legacy-OMEMO recipients, whose payload can't carry structured metadata. A
 * XEP-0428 `<fallback for="urn:xmpp:reactions:0">` marks the whole body so
 * XEP-0444-aware clients strip it and render the reaction natively instead.
 *
 * @param {import('../../shared/types').ChatBoxOrMUC} chatbox
 * @param {import('../../shared/message').default} message - the message being reacted to (for its text)
 * @param {string} msg_id - the id of the message being reacted to
 * @param {string[]} emojis - the user's current reaction set (empty on retraction)
 * @returns {Promise<void>} rejects if the encrypted send fails
 */
function sendEncryptedReaction(chatbox, message, msg_id, emojis) {
    const extensions = [
        stx`<reactions xmlns="${Strophe.NS.REACTIONS}" id="${msg_id}">
            ${emojis.map((reaction) => stx`<reaction>${reaction}</reaction>`)}
        </reactions>`,
    ];
    const body = buildReactionFallbackBody(message.getMessageText(), emojis);
    // A retraction (empty set) has no body, so there's nothing to mark.
    if (body) {
        extensions.push(stx`<fallback xmlns="${Strophe.NS.FALLBACK}" for="${Strophe.NS.REACTIONS}"><body/></fallback>`);
    }
    return api.omemo.send(chatbox, body, extensions);
}
