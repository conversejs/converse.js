/**
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 *
 * Behavioural tests for the XEP-0147 dispatch (../xmpp-uri-dispatch.js). The
 * dispatcher isn't exported from the bundle and binds the bundle's own `api`
 * singleton, so it's exercised the way a user reaches it: by clicking a rendered
 * `xmpp:` link in a message. The link's href is rewritten to the exact URI under
 * test just before the click, which isolates the dispatch logic from the message
 * linkifier (the click handler reads `currentTarget.href`).
 */
import mock from './mock.js';
import converse from '../../../dist/converse.js';

const { u, Strophe, sizzle, stx } = converse.env;

/**
 * Render a handled `xmpp:` link in a 1:1 chat and point it at `href`, WITHOUT
 * clicking it (so a test can set up state, e.g. a draft, before the click).
 * @param {any} _converse
 * @param {string} href
 */
async function renderXMPPURI(_converse, href) {
    await mock.waitForRoster(_converse, 'current');
    const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
    await mock.openChatBoxFor(_converse, contact_jid);
    const view = _converse.chatboxviews.get(contact_jid);

    // A handled xmpp: URI in the body so the texture renderer attaches the in-app
    // click handler; the href is rewritten below to the precise URI under test.
    _converse.handleMessageStanza(stx`<message
            from="${contact_jid}"
            to="${_converse.api.connection.get().jid}"
            type="chat"
            id="${u.getUniqueId()}"
            xmlns="jabber:client">
        <body>xmpp:someone@montague.lit?join</body>
    </message>`);

    const link = await u.waitUntil(() => view.querySelector('.chat-msg__text a'));
    link.href = href;
    return link;
}

/**
 * Render a handled `xmpp:` link in a 1:1 chat, point it at `href`, and click it.
 * @param {any} _converse
 * @param {string} href
 */
async function clickXMPPURI(_converse, href) {
    const link = await renderXMPPURI(_converse, href);
    link.click();
    return link;
}

describe('The XEP-0147 xmpp: URI dispatcher', function () {
    it(
        'message action opens the composer seeded with the body as a draft (no confirm when empty)',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            // The target chat isn't open (no draft to lose), so seeding is silent.
            await clickXMPPURI(_converse, 'xmpp:mercutio@montague.lit?message;body=Hello%20there');
            const chat = await u.waitUntil(() => _converse.chatboxes.get('mercutio@montague.lit'));
            await u.waitUntil(() => chat.get('draft') === 'Hello there');
            expect(chat.get('draft')).toBe('Hello there');
            expect(api.confirm).not.toHaveBeenCalled();
        }),
    );

    it(
        'message action replaces an unsent draft after the clobber is confirmed',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const link = await renderXMPPURI(_converse, `xmpp:${jid}?message;body=New%20message`);
            _converse.chatboxes.get(jid).set('draft', 'half-typed');

            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            link.click();
            await u.waitUntil(() => _converse.chatboxes.get(jid).get('draft') === 'New message');
            expect(api.confirm).toHaveBeenCalled();
        }),
    );

    it(
        'message action keeps the unsent draft when the clobber is cancelled',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const link = await renderXMPPURI(_converse, `xmpp:${jid}?message;body=New%20message`);
            _converse.chatboxes.get(jid).set('draft', 'half-typed');

            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(false));
            link.click();
            await u.waitUntil(() => api.confirm.calls.count() === 1);
            expect(_converse.chatboxes.get(jid).get('draft')).toBe('half-typed');
        }),
    );

    it(
        'roster action adds a contact (without a subscription) after confirmation',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            await clickXMPPURI(_converse, 'xmpp:someone@montague.lit?roster;name=Someone;group=Friends');
            await u.waitUntil(() => api.confirm.calls.count() === 1);
            expect(api.confirm.calls.argsFor(0)[1]).toBe('Add someone@montague.lit to your contacts?');

            const { IQ_stanzas } = api.connection.get();
            const iq = await u.waitUntil(() =>
                IQ_stanzas.find(
                    (iq) =>
                        sizzle(
                            `iq[type="set"] query[xmlns="${Strophe.NS.ROSTER}"] item[jid="someone@montague.lit"]`,
                            iq,
                        ).length,
                ),
            );
            const item = iq.querySelector('item');
            expect(item.getAttribute('name')).toBe('Someone');
            expect(item.querySelector('group').textContent).toBe('Friends');
        }),
    );

    it(
        'roster action is a no-op when the confirmation is cancelled',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(false));
            await clickXMPPURI(_converse, 'xmpp:someone@montague.lit?roster');
            await u.waitUntil(() => api.confirm.calls.count() === 1);

            const { IQ_stanzas } = api.connection.get();
            expect(IQ_stanzas.some((iq) => sizzle('item[jid="someone@montague.lit"]', iq).length)).toBe(false);
        }),
    );

    it(
        'roster action asks to accept the request of someone who asked, and only then lets them see our presence',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const link = await renderXMPPURI(_converse, 'xmpp:paris@montague.lit?roster');
            await mock.createContacts(_converse, 'requesting');
            const jid = mock.req_jids.find((j) => j.startsWith('paris'));
            link.href = `xmpp:${jid}?roster`;

            const { sent_stanzas } = api.connection.get();
            const authorized = () => sent_stanzas.some((s) => s.matches(`presence[type="subscribed"][to="${jid}"]`));
            let authorized_before_confirm;
            spyOn(api, 'confirm').and.callFake(() => {
                authorized_before_confirm = authorized();
                return Promise.resolve(true);
            });
            link.click();

            await u.waitUntil(() => api.confirm.calls.count() === 1);
            expect(api.confirm.calls.argsFor(0)[1]).toBe(`Accept ${jid}'s contact request?`);
            expect(authorized_before_confirm).toBe(false);
            const iq = await u.waitUntil(() =>
                api.connection.get().IQ_stanzas.find((iq) => sizzle(`item[jid="${jid}"]`, iq).length),
            );
            api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq type="result" id="${iq.getAttribute('id')}" to="${api.connection.get().jid}" xmlns="jabber:client"/>`,
                    ),
                );
            await u.waitUntil(authorized);
        }),
    );

    it(
        'roster action does nothing, and asks nothing, for a contact it would not change',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const link = await renderXMPPURI(_converse, `xmpp:${jid}?roster`);
            const contact = await api.contacts.get(jid);
            link.href = `xmpp:${jid}?roster;name=${encodeURIComponent(contact.get('nickname'))}`;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            const { IQ_stanzas } = api.connection.get();
            const before = IQ_stanzas.length;

            link.click();
            await new Promise((resolve) => setTimeout(resolve, 100));
            expect(api.confirm).not.toHaveBeenCalled();
            expect(IQ_stanzas.slice(before).some((iq) => sizzle(`item[jid="${jid}"]`, iq).length)).toBe(false);
        }),
    );

    it(
        'roster action asks to rename a contact, and keeps the groups the link leaves out',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            const link = await renderXMPPURI(_converse, `xmpp:${jid}?roster;name=Benvolio`);
            const groups = (await api.contacts.get(jid)).get('groups');
            expect(groups.length).toBeGreaterThan(0);
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));

            link.click();
            await u.waitUntil(() => api.confirm.calls.count() === 1);
            expect(api.confirm.calls.argsFor(0)[1]).toBe(`Change the name of ${jid} to Benvolio?`);
            const iq = await u.waitUntil(() =>
                api.connection.get().IQ_stanzas.find((iq) => sizzle(`item[jid="${jid}"]`, iq).length),
            );
            expect(iq.querySelector('item').getAttribute('name')).toBe('Benvolio');
            expect(sizzle('group', iq).map((g) => g.textContent)).toEqual(groups);
        }),
    );

    it(
        'join action opens the groupchat after confirmation, naming the nick it will use',
        mock.initConverse(converse, ['chatBoxesFetched'], { allow_bookmarks: false }, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            // Asserted on the event rather than the room: opening a groupchat
            // waits for disco replies that only `mock.openAndEnterMUC` gives.
            const triggered = new Promise((resolve) => api.listen.once('openConversation', resolve));
            await clickXMPPURI(_converse, 'xmpp:coven@chat.shakespeare.lit?join;nick=romeo');
            expect(await triggered).toEqual({
                view: 'room',
                jid: 'coven@chat.shakespeare.lit',
                attrs: { nick: 'romeo' },
            });
            expect(api.confirm).toHaveBeenCalledOnce();
            expect(api.confirm.calls.argsFor(0)[1]).toBe('Join the groupchat coven@chat.shakespeare.lit as romeo?');
        }),
    );

    it(
        'join action is a no-op when the confirmation is cancelled',
        mock.initConverse(converse, ['chatBoxesFetched'], { allow_bookmarks: false }, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(false));
            const triggered = [];
            api.listen.on('openConversation', (data) => triggered.push(data));
            await clickXMPPURI(_converse, 'xmpp:coven@chat.shakespeare.lit?join');
            await u.waitUntil(() => api.confirm.calls.count() === 1);
            await new Promise((resolve) => setTimeout(resolve));
            expect(api.confirm.calls.argsFor(0)[1]).toBe('Join the groupchat coven@chat.shakespeare.lit?');
            expect(triggered).toEqual([]);
        }),
    );

    it(
        "join action doesn't ask again for a groupchat that's already open",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            await mock.openAndEnterMUC(_converse, 'coven@chat.shakespeare.lit', 'romeo');
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            const triggered = new Promise((resolve) => api.listen.once('openConversation', resolve));
            await clickXMPPURI(_converse, 'xmpp:coven@chat.shakespeare.lit?join');
            expect(await triggered).toEqual(
                jasmine.objectContaining({ view: 'room', jid: 'coven@chat.shakespeare.lit' }),
            );
            expect(api.confirm).not.toHaveBeenCalled();
        }),
    );

    it(
        'subscribe action sends a presence subscription after confirmation',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            // A JID already in the roster takes the `subscribeToPresence` branch,
            // which sends the subscribe presence deterministically.
            const target = mock.cur_names[2].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await clickXMPPURI(_converse, `xmpp:${target}?subscribe`);

            const { sent_stanzas } = api.connection.get();
            const pres = await u.waitUntil(() =>
                sent_stanzas.find((s) => s.matches?.('presence[type="subscribe"]') && s.getAttribute('to') === target),
            );
            expect(pres).toBeDefined();
        }),
    );

    it(
        'remove action removes the contact from the roster after confirmation',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            const target = mock.cur_names[1].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await clickXMPPURI(_converse, `xmpp:${target}?remove`);
            expect(api.confirm).toHaveBeenCalled();

            // The roster-remove IQ is the deterministic effect; whether an
            // unsubscribe/unsubscribed presence also goes out depends on the
            // contact's subscription state, which isn't what this asserts.
            const { IQ_stanzas } = api.connection.get();
            const iq = await u.waitUntil(() =>
                IQ_stanzas.find((iq) => sizzle(`item[jid="${target}"][subscription="remove"]`, iq).length),
            );
            expect(iq).toBeDefined();
        }),
    );

    it(
        'unsubscribe action sends an unsubscribe presence after confirmation',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const { api } = _converse;
            spyOn(api, 'confirm').and.callFake(() => Promise.resolve(true));
            await clickXMPPURI(_converse, 'xmpp:someone@montague.lit?unsubscribe');

            const { sent_stanzas } = api.connection.get();
            const pres = await u.waitUntil(() =>
                sent_stanzas.find(
                    (s) =>
                        s.matches?.('presence[type="unsubscribe"]') && s.getAttribute('to') === 'someone@montague.lit',
                ),
            );
            expect(pres).toBeDefined();
        }),
    );

    /**
     * Render `body` as an incoming message and click the link it linkifies to,
     * without rewriting the href. This exercises the link template's decision of
     * whether to claim the URI at all, which `clickXMPPURI` deliberately bypasses.
     * @param {any} _converse
     * @param {string} body
     * @param {MouseEventInit} [click_init] - Extra click properties, such as modifier keys.
     * @returns {Promise<MouseEvent>} The dispatched click, for `defaultPrevented`.
     */
    async function clickLinkifiedURI(_converse, body, click_init = {}) {
        // Otherwise an https invitation link left to the browser is prevented
        // by the message's external link confirmation, which has tests of its own.
        _converse.api.settings.set('confirm_external_links', false);
        await mock.waitForRoster(_converse, 'current');
        const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
        await mock.openChatBoxFor(_converse, contact_jid);
        const view = _converse.chatboxviews.get(contact_jid);

        _converse.handleMessageStanza(stx`<message
                from="${contact_jid}"
                to="${_converse.api.connection.get().jid}"
                type="chat"
                id="${u.getUniqueId()}"
                xmlns="jabber:client">
            <body>${body}</body>
        </message>`);

        const link = await u.waitUntil(() => view.querySelector('.chat-msg__text a'));
        const ev = new MouseEvent('click', { bubbles: true, cancelable: true, ...click_init });
        link.dispatchEvent(ev);
        return ev;
    }

    it(
        'handles a bare xmpp: JID in-app instead of handing it to the OS',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            // A query-less URI is what a "chat with me" link looks like in the
            // wild. It used to render as a plain anchor, so the click escaped to
            // the OS and opened whichever native client owned the xmpp: scheme.
            const ev = await clickLinkifiedURI(_converse, 'xmpp:tybalt@montague.lit');

            // preventDefault is the proof that the OS never sees the click.
            expect(ev.defaultPrevented).toBe(true);
            await u.waitUntil(() => _converse.chatboxes.get('tybalt@montague.lit'));
            expect(_converse.chatboxes.get('tybalt@montague.lit')).toBeDefined();
        }),
    );

    it(
        'still leaves an unsupported query action to the OS handler',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            // Not in HANDLED_ACTIONS, so the anchor stays a plain link.
            expect((await clickLinkifiedURI(_converse, 'xmpp:romeo@montague.lit?vcard')).defaultPrevented).toBe(false);
        }),
    );

    it(
        'leaves a domain-only JID to the OS handler rather than swallowing the click',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            // A service or XEP-0100 gateway has no localpart, and Converse can't
            // open a chat with one (chat creation goes through api.contacts.add,
            // which requires a localpart, so the chatbox is never created).
            // Handing the click on is better than claiming it and doing nothing.
            const ev = await clickLinkifiedURI(_converse, 'xmpp:montague.lit');
            expect(ev.defaultPrevented).toBe(false);
            expect(_converse.chatboxes.get('montague.lit')).toBeUndefined();
        }),
    );

    it(
        'handles an https invitation link in-app, as the xmpp: URI it wraps',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const ev = await clickLinkifiedURI(_converse, 'https://xmpp.link/#tybalt@montague.lit');
            expect(ev.defaultPrevented).toBe(true);
            await u.waitUntil(() => _converse.chatboxes.get('tybalt@montague.lit'));
            expect(_converse.chatboxes.get('tybalt@montague.lit')).toBeDefined();
        }),
    );

    it(
        'handles a shareable link on the page set in shareable_link_url in-app',
        mock.initConverse(
            converse,
            ['chatBoxesFetched'],
            { shareable_link_url: 'https://chat.example.org/converse/' },
            async function (_converse) {
                const ev = await clickLinkifiedURI(_converse, 'https://chat.example.org/converse/#tybalt@montague.lit');
                expect(ev.defaultPrevented).toBe(true);
                await u.waitUntil(() => _converse.chatboxes.get('tybalt@montague.lit'));
            },
        ),
    );

    it(
        'leaves a link to the shareable_link_url page that holds no JID to the browser',
        mock.initConverse(
            converse,
            ['chatBoxesFetched'],
            { shareable_link_url: 'https://chat.example.org/converse/' },
            async function (_converse) {
                const ev = await clickLinkifiedURI(
                    _converse,
                    'https://chat.example.org/converse/#converse/chat/tybalt%40montague.lit',
                );
                expect(ev.defaultPrevented).toBe(false);
            },
        ),
    );

    it(
        'leaves an invitation link it cannot act on to the browser',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            // A domain-only JID, which Converse can't open a chat with.
            const ev = await clickLinkifiedURI(_converse, 'https://xmpp.link/#montague.lit');
            expect(ev.defaultPrevented).toBe(false);
        }),
    );

    it(
        'leaves a modified click on an invitation link to the browser',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            // Ctrl/Cmd-click asks for a new tab, which here is the invitation page.
            const ev = await clickLinkifiedURI(_converse, 'https://xmpp.link/#tybalt@montague.lit', {
                ctrlKey: true,
            });
            expect(ev.defaultPrevented).toBe(false);
            expect(_converse.chatboxes.get('tybalt@montague.lit')).toBeUndefined();
        }),
    );

    it(
        'leaves a modified click on an xmpp: link to the browser',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const ev = await clickLinkifiedURI(_converse, 'xmpp:tybalt@montague.lit', { metaKey: true });
            expect(ev.defaultPrevented).toBe(false);
            expect(_converse.chatboxes.get('tybalt@montague.lit')).toBeUndefined();
        }),
    );
});
