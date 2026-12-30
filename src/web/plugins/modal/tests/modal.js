import { userEvent } from 'vitest/browser';
import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

describe('A modal', function () {
    it(
        'is a native modal dialog, which closes on Escape and returns focus to its opener',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const button = document.createElement('button');
            button.textContent = 'Add groupchat';
            button.addEventListener('click', () => _converse.api.modal.show('converse-add-muc-modal'));
            document.body.append(button);

            const counts = /** @type {Record<string, number>} */ ({});
            const count = (/** @type {Event} */ ev) => (counts[ev.type] = (counts[ev.type] ?? 0) + 1);
            const names = ['shown', 'hide', 'hidden'].map((n) => `converse:modal:${n}`);
            names.forEach((name) => document.addEventListener(name, count));

            await userEvent.click(button);
            const modal = _converse.api.modal.get('converse-add-muc-modal');
            await u.waitUntil(() => modal.isOpen());
            const dialog = modal.querySelector('dialog');
            expect(dialog.matches(':modal')).toBe(true);
            expect(dialog.contains(document.activeElement)).toBe(true);
            expect(dialog.getAttribute('aria-labelledby')).toBe('converse-add-muc-modal-title');

            await userEvent.keyboard('{Escape}');
            await u.waitUntil(() => !modal.isConnected);
            expect(document.activeElement).toBe(button);
            expect(_converse.api.modal.get('converse-add-muc-modal')).toBeUndefined();

            names.forEach((name) => document.removeEventListener(name, count));
            expect(counts).toEqual(Object.fromEntries(names.map((n) => [n, 1])));
            button.remove();
        }),
    );

    it(
        'closes on a click on its backdrop, but not on one inside it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const modal = await mock.openAddMUCModal(_converse);
            await userEvent.click(modal.querySelector('.modal-body'));
            expect(modal.isOpen()).toBe(true);

            await userEvent.click(modal.querySelector('dialog'), { position: { x: 5, y: 5 } });
            await u.waitUntil(() => !modal.isConnected);
        }),
    );

    it(
        "closes on its header's close button",
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const modal = await mock.openAddMUCModal(_converse);
            await userEvent.click(modal.querySelector('.modal-header [data-converse-dismiss]'));
            await u.waitUntil(() => !modal.isConnected);
        }),
    );

    it(
        'shows the latest alert when another is raised while it is open',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            _converse.api.alert('info', 'First', 'The first alert');
            const modal = await u.waitUntil(() => _converse.api.modal.get('converse-alert-modal'));
            await u.waitUntil(() => modal.isOpen());

            _converse.api.alert('info', 'Second', 'The second alert');
            await u.waitUntil(() => modal.querySelector('.modal-body').textContent.includes('The second alert'));
            expect(modal.querySelector('.modal-title').textContent).toBe('Second');
        }),
    );

    it(
        'is closed and removed when the user logs out',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const modal = await mock.openAddMUCModal(_converse);
            await _converse.api.user.logout();
            await u.waitUntil(() => !modal.isConnected);
        }),
    );
});

describe('A confirm modal', function () {
    it(
        'resolves with its fields when confirmed',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const result = _converse.api.confirm('Are you sure?');
            const modal = await u.waitUntil(() => document.querySelector('converse-confirm-modal'));
            await u.waitUntil(() => modal.isOpen());

            await userEvent.click(modal.querySelector('button[type="submit"]'));
            expect(await result).toEqual([]);
        }),
    );

    it(
        'is rejected when it is taken off the page, or there is no page to show it on',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const result = _converse.api.confirm('Are you sure?');
            const modal = await u.waitUntil(() => document.querySelector('converse-confirm-modal'));
            await u.waitUntil(() => modal.isOpen());
            document.querySelector('#converse-modals').remove();
            expect(await result).toBe(false);
            expect(await _converse.api.confirm('Are you sure?')).toBe(false);
        }),
    );

    it(
        'is rejected by Escape, and not confirmed by an Enter key outside of it',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const result = _converse.api.confirm('Are you sure?');
            const modal = await u.waitUntil(() => document.querySelector('converse-confirm-modal'));
            await u.waitUntil(() => modal.isOpen());

            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
            await userEvent.keyboard('{Escape}');
            expect(await result).toBe(false);
        }),
    );
});
