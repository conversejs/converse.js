import HeadlinesFeed from './feed.js';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import { HEADLINES_TYPE } from '../../shared/constants.js';
import { isHeadline, isIncomingServerMessage } from '../../shared/parsers.js';
import { parseMessage } from '../../plugins/chat/parsers.js';

/**
 * Handler method for all incoming messages of type "headline".
 * @param { Element } stanza
 */
export async function onHeadlineMessage(stanza) {
    if (isHeadline(stanza) || (await isIncomingServerMessage(stanza))) {
        const from_jid = stanza.getAttribute('from');

        await api.waitUntil('rosterInitialized');
        if (
            from_jid.includes('@') &&
            !_converse.state.roster.get(from_jid) &&
            !api.settings.get('allow_non_roster_messaging')
        ) {
            return;
        }
        if (stanza.querySelector('body') === null) {
            // Avoid creating a chat box if we have nothing to show inside it.
            return;
        }

        const chatbox = await api.chatboxes.create(
            from_jid,
            {
                'id': from_jid,
                'jid': from_jid,
                'type': HEADLINES_TYPE,
                'from': from_jid,
            },
            HeadlinesFeed,
        );
        const attrs = await parseMessage(stanza);
        // There's no feed if we have another type of chat with the sender, but the headline is still announced.
        await chatbox?.createMessage(attrs);
        const data = /** @type {import('../../shared/types').MessageEventData} */ ({
            chatbox: chatbox ?? undefined,
            stanza,
            attrs,
        });
        api.trigger('message', data);
    }
}
