import { userEvent } from 'vitest/browser';
import mock from '../../tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

/**
 * @param {Element} dropdown
 */
function isOpen(dropdown) {
    const menu = dropdown.querySelector('.dropdown-menu');
    return menu.classList.contains('show') && menu.matches(':popover-open');
}

describe('A dropdown menu', function () {
    it(
        'closes when another opens, on a click outside and on Escape, and keeps its arrow keys',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.openControlBox(_converse);
            const contacts = await u.waitUntil(() => document.querySelector('converse-dropdown.dropdown--contacts'));
            const rooms = await u.waitUntil(() => document.querySelector('converse-rooms-list converse-dropdown'));

            await userEvent.click(contacts.querySelector('button'));
            await u.waitUntil(() => isOpen(contacts));

            await userEvent.keyboard('{ArrowDown}');
            await userEvent.keyboard('{ArrowDown}');
            const items = contacts.querySelectorAll('.dropdown-menu li');
            expect(items[1].classList.contains('selected')).toBe(true);

            await userEvent.click(rooms.querySelector('button'));
            await u.waitUntil(() => isOpen(rooms) && !isOpen(contacts));

            await userEvent.click(document.querySelector('#controlbox .controlbox-heading--contacts'));
            await u.waitUntil(() => !isOpen(rooms));

            await userEvent.click(contacts.querySelector('button'));
            await u.waitUntil(() => isOpen(contacts));
            await userEvent.keyboard('{Escape}');
            await u.waitUntil(() => !isOpen(contacts));
            expect(contacts.querySelector('button').getAttribute('aria-expanded')).toBe('false');
        }),
    );

    it(
        'still opens after its element was moved in the DOM',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.openControlBox(_converse);
            const dropdown = await u.waitUntil(() =>
                document.querySelector('converse-roster-contact converse-dropdown'),
            );
            await dropdown.updateComplete;

            // Lit moves rows like this when the roster is sorted again
            const row = dropdown.closest('.list-item');
            row.parentElement.append(row);
            dropdown.querySelector('button').click();
            expect(isOpen(dropdown)).toBe(true);

            // Moving it closes the open menu, and one click opens it again
            row.parentElement.append(row);
            expect(isOpen(dropdown)).toBe(false);
            dropdown.querySelector('button').click();
            expect(isOpen(dropdown)).toBe(true);
        }),
    );

    it(
        "isn't clipped by the scrolling chat it's opened from",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            await mock.openControlBox(_converse);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            for (let i = 0; i < 20; i++) {
                await mock.setComposerText(view, `Message ${i}`);
                await mock.pressComposerKey(view, 'Enter');
            }
            await u.waitUntil(() => view.querySelectorAll('.chat-msg__text').length === 20);

            const message = Array.from(view.querySelectorAll('.chat-msg')).pop();
            message.scrollIntoView({ block: 'end' });
            await userEvent.hover(message);
            const dropdown = message.querySelector('converse-dropdown.chat-msg__actions');
            await userEvent.click(dropdown.querySelector('button'));
            await u.waitUntil(() => isOpen(dropdown));

            const rect = dropdown.querySelector('.dropdown-menu').getBoundingClientRect();
            expect(rect.top).toBeGreaterThanOrEqual(0);
            expect(rect.left).toBeGreaterThanOrEqual(0);
            expect(rect.bottom).toBeLessThanOrEqual(window.innerHeight);
            expect(rect.right).toBeLessThanOrEqual(window.innerWidth);
        }),
    );
});
