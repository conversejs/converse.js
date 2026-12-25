import { page, userEvent } from 'vitest/browser';
import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

describe('The fullscreen sidebar', function () {
    it(
        'resizes alongside an open chat',
        mock.initConverse(converse, ['chatBoxesFetched'], { view_mode: 'fullscreen' }, async function (_converse) {
            await page.viewport(1200, 720);
            await u.waitUntil(() => window.innerWidth === 1200);
            await mock.waitForRoster(_converse, 'current', 1);
            const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, jid);
            const chat = _converse.chatboxviews.get(jid);
            const sidebar = document.querySelector('#controlbox');
            await u.waitUntil(() => chat.querySelector('.box-flyout'));
            const handle = await u.waitUntil(() => sidebar.querySelector('.sidebar-resizer'));
            expect(handle.clientHeight).toBeGreaterThan(0);
            const initial = sidebar.clientWidth;
            await userEvent.pointer([
                { target: handle, keys: '[MouseLeft>]' },
                { target: chat, coords: { x: 100, y: 120 }, keys: '[/MouseLeft]' },
            ]);
            await u.waitUntil(() => sidebar.clientWidth > initial);
            expect(sidebar.clientWidth + chat.clientWidth).toBe(sidebar.parentElement.clientWidth);
            expect(chat.querySelector('.box-flyout').clientWidth).toBe(chat.clientWidth);
            const width = sidebar.clientWidth;
            handle.focus();
            await userEvent.keyboard('{ArrowLeft}');
            expect(sidebar.clientWidth).toBeLessThan(width);
            const app = sidebar.parentElement;
            app.dir = 'rtl';
            const smaller = sidebar.clientWidth;
            await userEvent.keyboard('{ArrowLeft}');
            expect(sidebar.clientWidth).toBeGreaterThan(smaller);
            app.removeAttribute('dir');
            await page.viewport(600, 720);
            await u.waitUntil(() => !sidebar.querySelector('.sidebar-resizer'));
            expect(chat.clientWidth).toBe(app.clientWidth);
        }),
    );
});
