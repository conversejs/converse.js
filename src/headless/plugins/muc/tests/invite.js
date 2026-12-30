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

describe('An invitation we receive', function () {
    const receive = (_converse, stanza) =>
        _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

    const invite = (_converse, from, muc_jid = MUC_JID) =>
        receive(
            _converse,
            stx`<message xmlns="jabber:client" from="${from}"><x xmlns="jabber:x:conference" jid="${muc_jid}"/></message>`,
        );

    /** Has a groupchat pass on an invitation, which it says is from the inviter. */
    const inviteThrough = (_converse, muc_jid, inviter) =>
        receive(
            _converse,
            stx`<message xmlns="jabber:client" from="${muc_jid}">
                    <x xmlns="${Strophe.NS.MUC_USER}"><invite from="${inviter}"/></x>
                </message>`,
        );

    /** Lets the hook's listeners, and what follows them, run. */
    const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

    it(
        'is asked about one at a time, contacts first, and not if the sender was blocked while it waited',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 1);
            const contact = _converse.state.roster.at(0).get('jid');
            const blocklist = Object.assign(new Map(), { clearStore: () => {} });
            _converse.state.blocklist = blocklist;
            api.trigger('blocklistInitialized');
            const answers = [];
            const ask = vi.fn(() => new Promise((resolve) => answers.push(resolve)));
            api.listen.on('confirmMUCInvitation', ask);

            invite(_converse, 'stranger@example.org');
            await u.waitUntil(() => answers.length);
            invite(_converse, 'stranger@example.org', 'second@example.org');
            invite(_converse, 'blocked@example.org', 'third@example.org');
            // What a groupchat says of who invites us doesn't make it one of our contacts.
            inviteThrough(_converse, 'room@example.org', contact);
            await settle();
            invite(_converse, contact, 'contact@example.org');
            await settle();
            blocklist.set('blocked@example.org', {});

            for (let i = 0; i < 4; i++) {
                await u.waitUntil(() => answers.length === i + 1);
                await settle();
                expect(ask).toHaveBeenCalledTimes(i + 1);
                answers[i](false);
            }
            await settle();
            expect(ask.mock.calls.map(([{ jid, sender }]) => [jid, sender])).toEqual([
                [MUC_JID, 'stranger@example.org'],
                ['contact@example.org', contact],
                ['second@example.org', 'stranger@example.org'],
                ['room@example.org', 'room@example.org'],
            ]);
        }),
    );

    it(
        'is ignored if a groupchat passes it on from someone we blocked',
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            _converse.state.blocklist = Object.assign(new Map([['blocked@example.org', {}]]), { clearStore: () => {} });
            api.trigger('blocklistInitialized');
            const ask = vi.fn(() => false);
            api.listen.on('confirmMUCInvitation', ask);
            const received = vi.fn();
            api.listen.on('roomInviteReceived', received);

            inviteThrough(_converse, MUC_JID, 'blocked@example.org/phone');
            inviteThrough(_converse, 'other@example.org', 'someone@example.org');
            await u.waitUntil(() => ask.mock.calls.length);
            await settle();
            expect(ask.mock.calls.map(([{ jid }]) => jid)).toEqual(['other@example.org']);
            expect(received.mock.calls.map(([{ jid }]) => jid)).toEqual(['other@example.org']);
        }),
    );

    /**
     * Holds back the timers with a certain delay.
     * @param {number} delay
     * @returns {() => void} Runs those that were set
     */
    function holdTimers(delay) {
        const held = [];
        const { setTimeout } = window;
        vi.spyOn(window, 'setTimeout').mockImplementation((callback, ms, ...args) =>
            ms === delay ? held.push(callback) : setTimeout(callback, ms, ...args),
        );
        return () => held.forEach((callback) => callback());
    }

    it(
        "doesn't wait for good for a groupchat that we accepted to join, but never answers",
        mock.initConverse(converse, [], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 0);
            const ask = vi.fn(() => true);
            _converse.api.listen.on('confirmMUCInvitation', ask);
            const runTimers = holdTimers(5000);

            invite(_converse, 'stranger1@example.org', 'one@example.org');
            invite(_converse, 'stranger2@example.org', 'two@example.org');
            await u.waitUntil(() => ask.mock.calls.length);
            await settle();
            expect(ask).toHaveBeenCalledOnce();

            runTimers();
            await u.waitUntil(() => ask.mock.calls.length === 2);
        }),
    );

    it(
        "isn't handled by the next session if the first ended while waiting for the blocklist",
        mock.initConverse(converse, [], {}, async (_converse) => {
            const { api } = _converse;
            await mock.waitForRoster(_converse, 'current', 0);
            const received = vi.fn();
            api.listen.on('roomInviteReceived', received);
            const runTimers = holdTimers(10000);

            inviteThrough(_converse, MUC_JID, 'someone@example.org');
            await api.user.logout();
            await api.user.login('romeo@montague.lit/orchard', 'secret');
            runTimers();
            await settle();
            expect(received).not.toHaveBeenCalled();
        }),
    );
});
