import mock from '../../tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

describe('A dropdown menu', function () {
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
            const menu = dropdown.querySelector('.dropdown-menu');
            row.parentElement.append(row);
            dropdown.querySelector('button').click();
            expect(menu.classList.contains('show')).toBe(true);

            // Moving it closes the open menu, and one click opens it again
            row.parentElement.append(row);
            expect(menu.classList.contains('show')).toBe(false);
            dropdown.querySelector('button').click();
            expect(menu.classList.contains('show')).toBe(true);
        }),
    );
});
