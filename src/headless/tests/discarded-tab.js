import mock from './mock.js';
import converse from '../dist/converse-headless.js';

const { Strophe, u } = converse.env;

const storage = new Strophe.MemoryStorageBackend();

const SETTINGS = {
    auto_login: false,
    enable_smacks: true,
    websocket_url: 'ws://montague.lit/ws',
    connection_options: { streamManagement: { storage } },
};

describe('A tab that was discarded', function () {
    it(
        'resumes its stream once it is loaded again',
        mock.initConverse(converse, [], SETTINGS, async function (_converse) {
            const { api } = _converse;
            mock.storeRunningTab(storage, 'discarded-tab');

            // Not awaited, since the stream is never resumed here
            api.user.login('romeo@montague.lit', 'secret');

            const { sent_stanzas } = await u.waitUntil(() => api.connection.get());
            const resume = await u.waitUntil(() => sent_stanzas.find((s) => s.tagName === 'resume'));
            expect(resume.getAttribute('previd')).toBe('some-long-sm-id');
            expect(_converse.session.get('roster_cached')).toBe(true);
            expect(sessionStorage.getItem('converse-tab-id')).toBe('discarded-tab');
        }),
    );
});
