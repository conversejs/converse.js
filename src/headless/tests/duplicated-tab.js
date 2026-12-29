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

describe('A duplicated tab', function () {
    it(
        'starts its own session, leaving the original its stream',
        mock.initConverse(converse, [], SETTINGS, async function (_converse) {
            const { api } = _converse;
            mock.storeRunningTab(storage, 'duplicated-tab');
            // The original tab is still running
            await new Promise((resolve) => {
                navigator.locks.request('converse-tab-duplicated-tab', () => {
                    resolve();
                    return new Promise(() => {});
                });
            });

            await api.user.login('romeo@montague.lit', 'secret');

            const { sent_stanzas } = api.connection.get();
            await u.waitUntil(() => sent_stanzas.some((s) => s.tagName === 'enable'));
            expect(sent_stanzas.some((s) => s.tagName === 'resume')).toBe(false);
            expect(_converse.session.get('roster_cached')).toBeFalsy();
            expect(sessionStorage.getItem('converse-tab-id')).not.toBe('duplicated-tab');
        }),
    );

    it(
        'keeps its own stream if the server binds the JID of a copied session',
        mock.initConverse(converse, [], SETTINGS, async function (_converse) {
            const { api } = _converse;
            const id = 'converse.session-mercutio@montague.lit';
            sessionStorage.setItem(`converse-test-session/${id}-${id}`, JSON.stringify({ id, active: true }));
            await api.connection.init('romeo@montague.lit');
            const proto = Object.getPrototypeOf(api.connection.get());
            const { bind } = proto;
            vi.spyOn(proto, 'bind').mockImplementation(function () {
                this.jid = 'mercutio@montague.lit/street';
                return bind.call(this);
            });

            await api.user.login('romeo@montague.lit', 'secret');
            await u.waitUntil(() => _converse.session.get('bare_jid') === 'mercutio@montague.lit');

            const conn = api.connection.get();
            const enabled = stx`<enabled xmlns="urn:xmpp:sm:3" id="new-sm-id" resume="true"/>`;
            conn._dataRecv(mock.createRequest(_converse, enabled));
            expect(conn.isStreamManagementEnabled()).toBe(true);
        }),
    );
});
