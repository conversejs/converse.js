import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u } = converse.env;

describe('The occupant modal', function () {
    it(
        'offers to copy the occupant ID and address, and leaves out a missing ID',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            const muc = await mock.openAndEnterMUC(_converse, 'lounge@montague.lit', 'romeo');
            const occupant = muc.occupants.create({
                nick: 'juliet',
                jid: 'juliet@capulet.lit/balcony',
                occupant_id: 'dd72603deec90a38ba552f7c68cbcc61bca202cd',
            });

            let modal = _converse.api.modal.show('converse-muc-occupant-modal', { model: occupant });
            await u.waitUntil(() => modal.isOpen() && modal.querySelectorAll('converse-copy-button').length === 2);
            const texts = Array.from(modal.querySelectorAll('converse-copy-button')).map((b) => b.text);
            expect(texts).toEqual(['juliet@capulet.lit/balcony', 'dd72603deec90a38ba552f7c68cbcc61bca202cd']);
            modal.close();

            occupant.save({ occupant_id: undefined });
            modal = _converse.api.modal.show('converse-muc-occupant-modal', { model: occupant });
            await u.waitUntil(() => modal.isOpen() && modal.querySelector('converse-copy-button'));
            expect(modal.querySelector('.text-occupant-id')).toBeNull();
        }),
    );
});
