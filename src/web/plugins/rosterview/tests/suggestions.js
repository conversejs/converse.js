import { userEvent } from 'vitest/browser';
import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { Strophe, sizzle, stx, u } = converse.env;

const STRANGER = 'stranger@example.org';
const FRIEND = 'friend@example.org';

/** Has a stranger suggest contacts, and returns the modal that asks about them. */
async function suggest(_converse) {
    _converse.api.connection.get()._dataRecv(
        mock.createRequest(
            _converse,
            stx`<message xmlns="jabber:client" from="${STRANGER}/phone">
                    <x xmlns="${Strophe.NS.ROSTERX}">
                        <item action="add" jid="${STRANGER}" name="${'Your admin '.repeat(50)}"/>
                        <item action="add" jid="${FRIEND}" name="Friend"><group>Pals</group></item>
                    </x>
                </message>`,
        ),
    );
    const modal = await u.waitUntil(() => document.querySelector('converse-confirm-modal'));
    await u.waitUntil(() => modal.isOpen());
    return modal;
}

/** The JIDs of the roster sets sent. */
const added = (_converse) =>
    _converse.api.connection
        .get()
        .IQ_stanzas.flatMap((s) => sizzle(`iq[type="set"] > query[xmlns="${Strophe.NS.ROSTER}"] > item`, s))
        .map((i) => i.getAttribute('jid'));

describe('Contacts suggested by someone (XEP-0144)', function () {
    it(
        'are listed by JID, and only the ticked ones are added',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 0);
            const modal = await suggest(_converse);

            expect(modal.textContent).toContain(`${STRANGER} suggests that you add these contacts`);
            const labels = [...modal.querySelectorAll('.form-check-label')].map((el) => el.textContent);
            expect(labels[0].startsWith(`${STRANGER} · "Your admin`)).toBe(true);
            expect(labels[0].length).toBeLessThan(150);
            expect(labels[1]).toBe(`${FRIEND} · "Friend" · Groups: Pals`);

            await userEvent.click(modal.querySelector(`input[name="${FRIEND}"]`));
            await userEvent.click(modal.querySelector('button[type="submit"]'));
            await u.waitUntil(() => added(_converse).length);
            expect(added(_converse)).toEqual([FRIEND]);
        }),
    );

    it.each(['{Enter}', '{Escape}'])('are not added when %s is pressed as the modal opens', (key) =>
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 0);
            const modal = await suggest(_converse);
            await userEvent.keyboard(key);
            await u.waitUntil(() => !modal.isConnected);
            await new Promise((resolve) => setTimeout(resolve, 50));
            expect(added(_converse)).toEqual([]);
        })(),
    );

    it(
        'come with the choice to block a stranger, which only declining does',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 0);
            await mock.waitUntilBlocklistInitialized(_converse);
            const { IQ_stanzas } = _converse.api.connection.get();
            const blocks = () => IQ_stanzas.filter((s) => sizzle(`block[xmlns="${Strophe.NS.BLOCKING}"]`, s).length);
            const tick = (modal, name) => userEvent.click(modal.querySelector(`input[name="${name}"]`));

            let modal = await suggest(_converse);
            await tick(modal, '/block');
            await tick(modal, FRIEND);
            await userEvent.click(modal.querySelector('button[type="submit"]'));
            const iq = await u.waitUntil(() => IQ_stanzas.find((s) => sizzle(`item[jid="${FRIEND}"]`, s).length));
            expect(added(_converse)).toEqual([FRIEND]);
            _converse.api.connection
                .get()
                ._dataRecv(
                    mock.createRequest(
                        _converse,
                        stx`<iq xmlns="jabber:client" type="result" id="${iq.getAttribute('id')}"/>`,
                    ),
                );
            expect(blocks()).toEqual([]);

            await u.waitUntil(() => !modal.isConnected);
            modal = await suggest(_converse);
            await tick(modal, '/block');
            await userEvent.click(modal.querySelector('form [data-converse-dismiss]'));
            await u.waitUntil(() => blocks().length);
            expect(sizzle('block > item', blocks()[0]).map((i) => i.getAttribute('jid'))).toEqual([STRANGER]);
            expect(added(_converse)).toEqual([FRIEND]);
        }),
    );
});
