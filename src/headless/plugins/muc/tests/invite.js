import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, sizzle, stx, u } = converse.env;

const MUC_JID = 'coven@chat.shakespeare.lit';
const INVITEE = 'hag66@shakespeare.lit';

describe('A direct invitation to a groupchat', function () {
    /**
     * Invites someone to a groupchat that has just been made members-only, while
     * we're still fetching its features, and that refuses to make them a member.
     * @param {string[]} readable - The affiliation lists the groupchat lets us read
     */
    async function inviteAndRefuse(_converse, readable) {
        const muc = await mock.openAndEnterMUC(_converse, MUC_JID, 'romeo');
        expect(muc.features.get('membersonly')).toBe(false);

        const connection = _converse.api.connection.get();
        const receive = (stanza) => connection._dataRecv(mock.createRequest(_converse, stanza));
        const refuse = (iq) =>
            receive(stx`
                    <iq from="${MUC_JID}" id="${iq.getAttribute('id')}" type="error" xmlns="jabber:client">
                        <error type="auth"><forbidden xmlns="${Strophe.NS.STANZAS}"/></error>
                    </iq>`);
        const sent = (selector) => u.waitUntil(() => connection.IQ_stanzas.find((iq) => sizzle(selector, iq).length));

        connection.IQ_stanzas.length = 0;
        receive(stx`
                <message from="${MUC_JID}" type="groupchat" xmlns="jabber:client">
                    <x xmlns="${Strophe.NS.MUC_USER}"><status code="104"/></x>
                </message>`);
        const info = await sent(`iq[to="${MUC_JID}"] query[xmlns="${Strophe.NS.DISCO_INFO}"]`);
        const invited = muc.directInvite(INVITEE);
        receive(stx`
                <iq from="${MUC_JID}" id="${info.getAttribute('id')}" type="result" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.DISCO_INFO}"><feature var="muc_membersonly"/></query>
                </iq>`);
        for (const affiliation of ['member', 'admin', 'owner']) {
            const list = await sent(`iq[type="get"] item[affiliation="${affiliation}"]`);
            if (readable.includes(affiliation)) {
                receive(stx`
                        <iq from="${MUC_JID}" id="${list.getAttribute('id')}" type="result" xmlns="jabber:client">
                            <query xmlns="${Strophe.NS.MUC_ADMIN}"/>
                        </iq>`);
            } else refuse(list);
        }
        const change = await sent(`iq[type="set"] item[affiliation="member"][jid="${INVITEE}"]`);
        refuse(change);
        const wasSent = () =>
            connection.sent_stanzas.some((s) => sizzle('x[xmlns="jabber:x:conference"]', s).length > 0);
        return { invited, wasSent };
    }

    it(
        "isn't sent if the groupchat refuses to make the invitee a member",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { invited, wasSent } = await inviteAndRefuse(_converse, ['member', 'admin', 'owner']);
            await expect(invited).rejects.toMatchObject({ name: 'forbidden' });
            expect(wasSent()).toBe(false);
        }),
    );

    it(
        'is sent despite that if the invitee may be on a list we may not read',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { invited, wasSent } = await inviteAndRefuse(_converse, ['member']);
            await invited;
            expect(wasSent()).toBe(true);
        }),
    );
});
