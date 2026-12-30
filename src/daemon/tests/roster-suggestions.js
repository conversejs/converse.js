import { afterEach, describe, expect, it } from 'vitest';
import { converse } from '@converse/headless';
import { JID, startDaemon } from './harness.js';

const { Strophe, stx, u } = converse.env;

describe('Suggested contacts (XEP-0144)', () => {
    let daemon;

    afterEach(async () => {
        await daemon?.stop();
    });

    /**
     * @param {string} from
     * @param {string} jid
     */
    const suggest = (from, jid) =>
        daemon.receive(stx`
            <message xmlns="jabber:client" from="${from}/phone" to="${JID}">
                <x xmlns="${Strophe.NS.ROSTERX}"><item action="add" jid="${jid}"/></x>
            </message>`);

    it.each([
        ['bot', undefined],
        ['owner_only', undefined],
        ['as_user', 'romeo@montague.lit'],
    ])('are ignored in %s mode', async (mode, owner) => {
        daemon = await startDaemon({ mode, owner });
        const stranger = `${mode}@example.org`;
        const { IQ_stanzas, sent_stanzas } = daemon.connection;

        suggest(stranger, stranger);
        // Vitest fails the run on an unhandled rejection.
        suggest('other@example.org', 'nope');
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(sent_stanzas.some((s) => s.getAttribute('type') === 'subscribe')).toBe(false);
        expect(IQ_stanzas.some((s) => s.querySelector(`item[jid="${stranger}"]`))).toBe(false);

        daemon.receive(stx`<presence xmlns="jabber:client" from="${stranger}" to="${JID}" type="subscribe"/>`);
        if (mode === 'bot') {
            await u.waitUntil(() =>
                sent_stanzas.some(
                    (s) => s.getAttribute('to') === stranger && s.getAttribute('type') === 'unsubscribed',
                ),
            );
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(sent_stanzas.some((s) => s.getAttribute('type') === 'subscribed')).toBe(false);
    });
});
