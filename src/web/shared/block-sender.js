import { _converse, api, log } from '@converse/headless';
import { __ } from 'i18n';

/**
 * A checkbox for a modal that asks about something someone sent, with which
 * the user can also block them when declining. Pass it to {@link blockIfTicked}
 * once they've declined.
 * @param {string} jid - The bare JID of who sent it, as vouched for by the server
 * @returns {import('plugins/modal/types').Field|null} Null if the sender is a
 *  contact, or if the server doesn't support blocking
 */
export function getBlockField(jid) {
    const { blocklist, roster } = _converse.state;
    if (!blocklist || roster.isKnown(jid)) return null;

    return {
        type: 'checkbox',
        // Has a slash, so that it can't clash with a field named after a bare JID.
        name: '/block',
        separate: true,
        label: __('If I decline, also block %1$s', jid),
    };
}

/**
 * @param {string} jid
 * @param {import('plugins/modal/types').Field|null} field
 * @param {object} session - The session the user was asked in
 */
export async function blockIfTicked(jid, field, session) {
    // The modal also closes when the user logs out, which declines nothing.
    if (field?.value !== 'on' || session !== _converse.session || !_converse.state.blocklist) return;

    try {
        await api.blocklist.add(jid);
        api.toast.show('sender-blocked', { type: 'success', body: __('You blocked %1$s', jid) });
    } catch (e) {
        log.error(e);
        api.alert('error', __('Error'), [__('Sorry, an error occurred while trying to block %1$s', jid)]);
    }
}
