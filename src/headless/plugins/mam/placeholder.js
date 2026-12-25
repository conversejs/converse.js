import { Model } from '@converse/skeletor';
import u, { getUniqueId } from '../../utils/index.js';

export default class MAMPlaceholderMessage extends Model {
    /**
     * The message whose `mam_gap` this placeholder is for, if it's for one.
     * @type {import('../../shared/message.js').default}
     */
    gap_message;

    defaults() {
        return {
            msgid: getUniqueId(),
            is_ephemeral: false,
        };
    }

    /**
     * @returns {Promise<import('./types').MAMQueryResult|undefined>} The archive's
     *  answer, which has an `error` if the query failed. Undefined if no query was made.
     */
    async fetchMissingMessages() {
        this.set('fetching', true);
        const options = {
            rsm: {
                before: this.get('before') ?? '', // We always query backwards (newest first)
            },
            mam: {
                start: this.get('start'),
                end: this.get('end'),
            },
        };
        const result = await u.mam.fetchArchivedMessages(this.collection.chatbox, options);
        // The gap is still there if the query failed or wasn't made, so keep the placeholder for
        // the next try. Without a query, one that only stands for the history before the oldest
        // message can go: that's asked for anyway, if there's an archive at all.
        const is_between_messages = this.gap_message || this.get('start') !== undefined;
        if (result?.error || (!result && is_between_messages)) {
            this.set('fetching', false);
            return result;
        }
        this.gap_message?.save({ mam_gap: null });
        this.destroy();
        return result;
    }
}
