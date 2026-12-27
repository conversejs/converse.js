import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { dayjs, sizzle, stx, u } = converse.env;

const settings = { no_vcard_mocks: true };

/**
 * @returns {Element[]} The vCard requests sent to the given JID.
 */
function getRequests(_converse, jid) {
    const { IQ_stanzas } = _converse.api.connection.get();
    return IQ_stanzas.filter((iq) => iq.getAttribute('to') === jid && sizzle('vCard', iq).length);
}

/**
 * Stores a vCard which was fetched the given number of days ago.
 */
function storeVCard(_converse, jid, days_ago, attrs = {}) {
    const vcard_updated = dayjs().subtract(days_ago, 'days').toISOString();
    return _converse.state.vcards.create({ jid, vcard_updated, ...attrs }, { lazy_load: true });
}

describe('A stored VCard', function () {
    it(
        'is fetched again when forced, without an open chat and also after an error',
        mock.initConverse(converse, ['chatBoxesFetched'], settings, async function (_converse) {
            const { api } = _converse;
            const jid = 'mercutio@montague.lit';
            const vcard = storeVCard(_converse, jid, 1, { role: 'Kinsman' });

            const respond = async (count, type, content) => {
                const iq = await u.waitUntil(() => getRequests(_converse, jid)[count - 1]);
                api.connection.get()._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq type="${type}" from="${jid}" to="${_converse.session.get('jid')}"
                                id="${iq.getAttribute('id')}" xmlns="jabber:client">${content}</iq>`,
                    ),
                );
            };

            let update = api.vcard.update(vcard, true);
            await respond(
                1,
                'error',
                stx`<error type="wait"><internal-server-error xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error>`,
            );
            await update;
            expect(vcard.get('vcard_error')).toBeDefined();
            expect(vcard.get('role')).toBe('Kinsman');

            update = api.vcard.update(vcard, true);
            await respond(2, 'result', stx`<vCard xmlns="vcard-temp"><ROLE>Friend</ROLE></vCard>`);
            await update;
            expect(vcard.get('vcard_error')).toBeUndefined();
            expect(vcard.get('role')).toBe('Friend');
        }),
    );

    it(
        'is only fetched again without force if it is an old one of an open MUC',
        mock.initConverse(converse, ['chatBoxesFetched'], settings, async function (_converse) {
            const { api, state } = _converse;
            const contact_jid = 'mercutio@montague.lit';
            const old_muc = 'old@conference.example.org';
            const recent_muc = 'recent@conference.example.org';
            const failed_muc = 'failed@conference.example.org';

            // An open one-on-one chat doesn't make a contact's vCard go stale.
            await mock.waitForRoster(_converse, 'current', 1);
            await api.chats.open(contact_jid);
            await u.waitUntil(() => getRequests(_converse, contact_jid).length);
            const contact_vcard = state.vcards.get(contact_jid);
            contact_vcard.save({ vcard_updated: dayjs().subtract(30, 'days').toISOString() });
            const { IQ_stanzas } = api.connection.get();
            while (IQ_stanzas.length) IQ_stanzas.pop();

            storeVCard(_converse, old_muc, 9);
            storeVCard(_converse, recent_muc, 5);
            storeVCard(_converse, failed_muc, 9, { vcard_error: new Date().toISOString() });
            for (const jid of [recent_muc, failed_muc]) {
                // The MUC itself sees to it that its vCard is fetched, if need be.
                state.chatboxes.add({ id: jid, jid, type: 'chatroom' });
            }
            api.vcard.update(contact_vcard);
            await mock.openAndEnterMUC(_converse, old_muc, 'romeo');

            await u.waitUntil(() => getRequests(_converse, old_muc).length);
            expect(getRequests(_converse, contact_jid).length).toBe(0);
            expect(getRequests(_converse, recent_muc).length).toBe(0);
            expect(getRequests(_converse, failed_muc).length).toBe(0);
        }),
    );

    it(
        'is fetched again when a MUC occupant without an open chat has a new avatar',
        mock.initConverse(converse, ['chatBoxesFetched'], settings, async function (_converse) {
            const muc_jid = 'lounge@montague.lit';
            const occupant_jid = `${muc_jid}/mercutio`;
            await mock.openAndEnterMUC(_converse, muc_jid, 'romeo');
            storeVCard(_converse, occupant_jid, 1, { image_hash: 'old-hash' });

            const receivePresence = (hash, type = '') =>
                _converse.api.connection.get()._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<presence from="${occupant_jid}" to="${_converse.session.get('jid')}" type="${type}" xmlns="jabber:client">
                                <x xmlns="http://jabber.org/protocol/muc#user">
                                    <item affiliation="member" role="participant"/>
                                </x>
                                <x xmlns="vcard-temp:x:update"><photo>${hash}</photo></x>
                            </presence>`,
                    ),
                );

            receivePresence('old-hash');
            const { occupants } = _converse.state.chatboxes.get(muc_jid);
            await u.waitUntil(() => occupants.findWhere({ nick: 'mercutio' })?.get('image_hash') === 'old-hash');
            expect(getRequests(_converse, occupant_jid).length).toBe(0);

            receivePresence('new-hash');
            await u.waitUntil(() => getRequests(_converse, occupant_jid).length);

            // Rejoining with the same avatar isn't a reason to fetch it once more,
            // even though the vCard doesn't match it yet.
            const occupant = occupants.findWhere({ nick: 'mercutio' });
            receivePresence('', 'unavailable');
            await u.waitUntil(() => occupant.get('image_hash') === '');
            receivePresence('new-hash');
            await u.waitUntil(() => occupant.get('image_hash') === 'new-hash');
            expect(getRequests(_converse, occupant_jid).length).toBe(1);
        }),
    );
});
