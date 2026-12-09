import converse from '../../../dist/converse-headless.js';
import mock from '../../../tests/mock.js';

const { stx, u, sizzle, Strophe } = converse.env;

/**
 * A bare-host JID (no localpart) names a server, a service or a XEP-0100
 * gateway. Such an entity is a legitimate correspondent: Prosody's
 * mod_pubsub_text_interface, for instance, is driven entirely by chat messages.
 *
 * Regression tests for https://github.com/conversejs/converse.js/issues/1509
 */
describe('A chat with a bare-host JID', function () {
    const service_jid = 'pubsub.montague.lit';

    /** @param {string} from @param {string} body @param {string} type */
    const messageFrom = (_converse, from, body, type = 'chat') => stx`
        <message type="${type}" from="${from}" to="${_converse.bare_jid}" id="${u.getUniqueId()}" xmlns="jabber:client">
            <body>${body}</body>
        </message>`;

    it(
        'can be opened at all',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);

            // This used to hang forever: ChatBox.setup() called setModelContact(),
            // which called api.contacts.add(), which throws on a localpart-less
            // JID, so the chatbox was never added to the collection and the
            // promise never settled.
            const chat = await api_open(_converse, service_jid);
            expect(chat).toBeDefined();
            expect(_converse.state.chatboxes.get(service_jid)).toBeDefined();
            // No roster contact exists for it, and that's fine.
            expect(chat.contact).toBe(null);
        }),
    );

    it(
        'receives type="chat" messages once the chat is open',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);
            await api_open(_converse, service_jid);

            await _converse.handleMessageStanza(messageFrom(_converse, service_jid, 'PubSub Service on montague.lit'));

            const chatbox = _converse.state.chatboxes.get(service_jid);
            await u.waitUntil(() => chatbox.messages.length);
            expect(chatbox.getMostRecentMessage().get('message')).toBe('PubSub Service on montague.lit');
        }),
    );

    it(
        'receives a gateway message buffered before the cached chat is restored',
        mock.initConverse(converse, [], { auto_login: false }, async (_converse) => {
            const { api, state } = _converse;
            const read_presences = Promise.withResolvers();
            const read_chats = Promise.withResolvers();
            const fetch_presences = vi
                .spyOn(_converse.exports.Presences.prototype, 'fetch')
                .mockImplementation(({ success }) => {
                    read_presences.promise.then(success);
                });
            const fetch = state.chatboxes.fetch;
            const fetch_chats = vi.spyOn(state.chatboxes, 'fetch').mockImplementation(async function (options) {
                await read_chats.promise;
                const { storage } = this;
                const key = storage.getItemName(service_jid);
                await storage.store.setItem(key, { id: service_jid, jid: service_jid, type: 'chatbox' });
                await storage.store.setItem(storage.name, [key]);
                return fetch.call(this, options);
            });

            await api.user.login('romeo@montague.lit/orchard', 'secret');
            await u.waitUntil(() => fetch_presences.mock.calls.length);
            const received = vi.fn();
            api.listen.on('message', received);
            const message = messageFrom(_converse, service_jid, 'Hello from the cached gateway');
            api.connection.get()._dataRecv(mock.createRequest(_converse, message));
            read_presences.resolve();
            await mock.waitForRoster(_converse, 'current', 1);
            expect(fetch_chats).toHaveBeenCalledOnce();
            expect(state.chatboxes.get(service_jid)).toBeUndefined();
            read_chats.resolve();
            await api.waitUntil('chatBoxesFetched');

            const chat = state.chatboxes.get(service_jid);
            expect(chat.get('type')).toBe('chatbox');
            await u.waitUntil(() => chat.messages.length, 1000);
            expect(chat.messages.pluck('body')).toEqual(['Hello from the cached gateway']);
            expect(received).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatbox: chat }));
        }),
    );

    it(
        'receives type="chat" messages from a gateway whose roster entry is still loading',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async (_converse) => {
            const { api, state } = _converse;
            const connection = api.connection.get();
            const receive = (stanza) => connection._dataRecv(mock.createRequest(_converse, stanza));
            const roster_iq = await u.waitUntil(() =>
                connection.IQ_stanzas.find((iq) => sizzle(`query[xmlns="${Strophe.NS.ROSTER}"]`, iq).length),
            );
            receive(messageFrom(_converse, service_jid, 'Hello from the gateway'));
            await new Promise((resolve) => setTimeout(resolve, 0));
            receive(stx`
                <iq type="result" id="${roster_iq.getAttribute('id')}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.ROSTER}">
                        <item jid="${service_jid}" subscription="both"/>
                    </query>
                </iq>`);

            const chatbox = await u.waitUntil(() => state.chatboxes.get(service_jid));
            expect(chatbox.get('type')).toBe('chatbox');
            await u.waitUntil(() => chatbox.messages.length);
            expect(chatbox.getMostRecentMessage().get('message')).toBe('Hello from the gateway');
        }),
    );

    it(
        'routes a bare-host server notice even if the roster fetch fails',
        mock.initConverse(converse, [], { auto_login: false }, async (_converse) => {
            const { api, state } = _converse;
            vi.spyOn(_converse.exports.RosterContacts.prototype, 'fetchRosterContacts').mockRejectedValue(
                new Error('Roster fetch failed'),
            );
            await api.user.login('romeo@montague.lit/orchard', 'secret');
            await api.waitUntil('rosterInitialized');
            const stanza = messageFrom(_converse, 'montague.lit', 'A server notice');
            api.connection.get()._dataRecv(mock.createRequest(_converse, stanza));

            const feed = await u.waitUntil(() => state.chatboxes.get('montague.lit'), 1000);
            expect(feed.get('type')).toBe('headline');
            await u.waitUntil(() => feed.messages.length);
            expect(feed.messages.pluck('body')).toEqual(['A server notice']);
        }),
    );

    it(
        'still treats an unsolicited bare-host message as a server notice',
        mock.initConverse(converse, ['rosterInitialized', 'chatBoxesInitialized'], {}, async (_converse) => {
            await mock.waitForRoster(_converse, 'current', 1);

            // The behaviour the 2016 workaround exists for: Prosody's
            // mod_watchregistrations sends registration notices as type="chat".
            // With no roster entry and no open chat, they must NOT open a chatbox
            // with a textarea the user can't usefully reply into.
            await _converse.handleMessageStanza(messageFrom(_converse, 'montague.lit', 'User romeo just registered'));

            await new Promise((resolve) => setTimeout(resolve, 250));
            expect(_converse.state.chatboxes.get('montague.lit')).toBeUndefined();
        }),
    );
});

/** Open a chat and wait for the box to actually exist, without hanging the spec. */
function api_open(_converse, jid) {
    _converse.api.chats.open(jid, {}, true);
    return u.waitUntil(() => _converse.state.chatboxes.get(jid));
}
