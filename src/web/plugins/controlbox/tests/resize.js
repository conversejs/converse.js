import { page, userEvent } from 'vitest/browser';
import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

describe('The fullscreen sidebar', function () {
    it(
        'restores the resized width after switching apps',
        mock.initConverse(converse, ['chatBoxesFetched'], { view_mode: 'fullscreen' }, async function (_converse) {
            await page.viewport(1200, 720);
            await mock.waitForRoster(_converse, 'current', 1);
            const selector = 'converse-app-chat .sidebar-resizer';
            const handle = await u.waitUntil(() => document.querySelector(selector));
            const sidebar = handle.closest('#controlbox');
            const initial = sidebar.clientWidth;
            handle.focus();
            await userEvent.keyboard('{ArrowRight}');
            await u.waitUntil(() => sidebar.clientWidth > initial);
            const width = sidebar.clientWidth;
            const percentage = String(Math.round((100 * width) / sidebar.parentElement.clientWidth));
            const switchTo = async (name) => {
                const button = await u.waitUntil(() =>
                    document.querySelector(`converse-app-switcher a.nav-link[data-app-name="${name}"]`),
                );
                button.click();
            };
            await switchTo('social');
            await u.waitUntil(() => !handle.isConnected);
            await switchTo('chat');
            const restored = await u.waitUntil(() => document.querySelector(selector));
            expect(restored.closest('#controlbox').clientWidth).toBe(width);
            expect(restored.getAttribute('aria-valuenow')).toBe(percentage);
        }),
    );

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
            const checkHandle = (rtl) => {
                const rect = handle.getBoundingClientRect();
                const edge = sidebar.getBoundingClientRect();
                const y = rect.top + rect.height / 2;
                const inside = rtl ? edge.left + 2 : edge.right - 2;
                expect(document.elementFromPoint(inside, y)).not.toBe(handle);
                expect(document.elementFromPoint(rect.left + rect.width / 2, y)).toBe(handle);
                if (rtl) expect(rect.right).toBeCloseTo(edge.left, 1);
                else expect(rect.left).toBeCloseTo(edge.right, 1);
            };
            checkHandle(false);
            const initial = sidebar.clientWidth;
            expect(handle.getAttribute('aria-valuenow')).toBe(
                String(Math.round((100 * initial) / sidebar.parentElement.clientWidth)),
            );
            await userEvent.pointer([
                { target: handle, keys: '[MouseLeft>]' },
                { target: chat, coords: { x: 100, y: 120 }, keys: '[/MouseLeft]' },
            ]);
            await u.waitUntil(() => sidebar.clientWidth > initial);
            expect(handle.matches(':focus-visible')).toBe(false);
            expect(sidebar.clientWidth + chat.clientWidth).toBe(sidebar.parentElement.clientWidth);
            expect(chat.querySelector('.box-flyout').clientWidth).toBe(chat.clientWidth);
            const width = sidebar.clientWidth;
            handle.focus();
            await userEvent.keyboard('{ArrowLeft}');
            expect(sidebar.clientWidth).toBeLessThan(width);
            const app = sidebar.parentElement;
            app.dir = 'rtl';
            checkHandle(true);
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
