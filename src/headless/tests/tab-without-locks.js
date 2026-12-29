import mock from './mock.js';
import converse from '../dist/converse-headless.js';

const { Strophe, stx, u } = converse.env;

const storage = new Strophe.MemoryStorageBackend();

const SETTINGS = {
    auto_login: false,
    enable_smacks: true,
    websocket_url: 'ws://montague.lit/ws',
    connection_options: { streamManagement: { storage } },
};

describe('A tab without Web Locks', function () {
    it(
        'starts its own session if the stored one might be of a running tab',
        mock.initConverse(converse, [], SETTINGS, async function (_converse) {
            const { api } = _converse;
            // As on a page served over plain HTTP
            vi.spyOn(navigator, 'locks', 'get').mockReturnValue(undefined);
            mock.storeRunningTab(storage, 'tab-without-locks');

            await api.user.login('romeo@montague.lit', 'secret');

            const { sent_stanzas } = api.connection.get();
            await u.waitUntil(() => sent_stanzas.some((s) => s.tagName === 'enable'));
            expect(sent_stanzas.some((s) => s.tagName === 'resume')).toBe(false);
            expect(_converse.session.get('roster_cached')).toBeFalsy();
        }),
    );

    it(
        'keeps its own stream when it logs in again with a JID that it used before',
        mock.initConverse(converse, [], SETTINGS, async function (_converse) {
            const { api } = _converse;
            const isActive = (jid) => {
                const id = `converse.session-${jid}`;
                return JSON.parse(sessionStorage.getItem(`converse-test-session/${id}-${id}`)).active;
            };
            // The server binds another JID, as it does for anonymous users
            await api.connection.init('romeo@montague.lit');
            const proto = Object.getPrototypeOf(api.connection.get());
            const { bind } = proto;
            vi.spyOn(proto, 'bind').mockImplementation(function () {
                this.jid = 'mercutio@montague.lit/street';
                return bind.call(this);
            });
            await api.user.login('romeo@montague.lit', 'secret');
            await u.waitUntil(() => _converse.session.get('bare_jid') === 'mercutio@montague.lit');
            const enabled = stx`<enabled xmlns="urn:xmpp:sm:3" id="own-sm-id" resume="true"/>`;
            api.connection.get()._dataRecv(mock.createRequest(_converse, enabled));

            // The connection is lost, and made anew
            api.connection.get().reset();
            api.user.login('romeo@montague.lit', 'secret');
            await u.waitUntil(() =>
                api.connection.get().sent_stanzas.some((s) => s.getAttribute('previd') === 'own-sm-id'),
            );

            // Another tab can tell that both sessions are in use, until this one is gone
            expect(isActive('romeo@montague.lit')).toBe(true);
            expect(isActive('mercutio@montague.lit')).toBe(true);
            window.dispatchEvent(new Event('pagehide'));
            await u.waitUntil(() => !isActive('romeo@montague.lit') && !isActive('mercutio@montague.lit'));
        }),
    );
});
