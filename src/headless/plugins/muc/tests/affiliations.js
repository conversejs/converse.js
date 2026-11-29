import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, sizzle, stx, u } = converse.env;

/**
 * Answers the requests for a groupchat's affiliation lists.
 * @param {object} _converse
 * @param {string} muc_jid
 * @param {Record<string, string[]>} lists - JIDs by affiliation
 */
async function answerAffiliationLists(_converse, muc_jid, lists) {
    const stanzas = _converse.api.connection.get().IQ_stanzas;
    for (const affiliation of ['owner', 'admin', 'member', 'outcast']) {
        const iq = await u.waitUntil(() =>
            stanzas.find(
                (s) =>
                    sizzle(
                        `iq[to="${muc_jid}"] query[xmlns="${Strophe.NS.MUC_ADMIN}"] item[affiliation="${affiliation}"]`,
                        s,
                    ).length,
            ),
        );
        _converse.api.connection.get()._dataRecv(
            mock.createRequest(
                _converse,
                stx`<iq xmlns="jabber:client" type="result" from="${muc_jid}" to="romeo@montague.lit/orchard" id="${iq.getAttribute('id')}">
                    <query xmlns="${Strophe.NS.MUC_ADMIN}">
                        ${(lists[affiliation] ?? []).map((jid) => stx`<item affiliation="${affiliation}" jid="${jid}"/>`)}
                    </query>
                </iq>`,
            ),
        );
    }
}

describe('Granting affiliations', function () {
    const muc_jid = 'lounge@montague.lit';

    it(
        'promotes, and bans a JID with no affiliation, but never demotes, bans a member or lifts a ban',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const granting = _converse.api.rooms.affiliations.grant(
                muc_jid,
                {
                    admin: ['benvolio@montague.lit', 'juliet@capulet.lit'],
                    member: ['romeo@montague.lit', 'mercutio@montague.lit', 'paris@verona.lit'],
                    outcast: ['tybalt@capulet.lit', 'nurse@capulet.lit'],
                },
                { dry_run: true },
            );
            await answerAffiliationLists(_converse, muc_jid, {
                owner: ['romeo@montague.lit'],
                admin: ['juliet@capulet.lit'],
                member: ['benvolio@montague.lit', 'nurse@capulet.lit'],
                outcast: ['paris@verona.lit'],
            });
            expect(await granting).toEqual({
                granted: [
                    { jid: 'benvolio@montague.lit', affiliation: 'admin' },
                    { jid: 'mercutio@montague.lit', affiliation: 'member' },
                    { jid: 'tybalt@capulet.lit', affiliation: 'outcast' },
                ],
                kept: [
                    { jid: 'romeo@montague.lit', affiliation: 'owner', asked: 'member' },
                    { jid: 'paris@verona.lit', affiliation: 'outcast', asked: 'member' },
                    { jid: 'nurse@capulet.lit', affiliation: 'member', asked: 'outcast' },
                ],
            });
        }),
    );

    it(
        'lifts a ban only for a JID in "unban", giving it the affiliation it is listed under, or none',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const granting = _converse.api.rooms.affiliations.grant(
                muc_jid,
                { member: ['paris@verona.lit', 'rosaline@capulet.lit'] },
                { unban: ['paris@verona.lit', 'tybalt@capulet.lit'] },
            );
            await answerAffiliationLists(_converse, muc_jid, {
                outcast: ['paris@verona.lit', 'tybalt@capulet.lit', 'rosaline@capulet.lit'],
            });
            const stanzas = _converse.api.connection.get().IQ_stanzas;
            const sets = await u.waitUntil(() => {
                const found = stanzas.filter((s) => s.getAttribute('type') === 'set');
                return found.length === 2 && found;
            });
            for (const iq of sets) {
                _converse.api.connection
                    .get()
                    ._dataRecv(
                        mock.createRequest(
                            _converse,
                            stx`<iq xmlns="jabber:client" type="result" from="${muc_jid}" to="romeo@montague.lit/orchard" id="${iq.getAttribute('id')}"/>`,
                        ),
                    );
            }
            expect(await granting).toEqual({
                granted: [
                    { jid: 'paris@verona.lit', affiliation: 'member' },
                    { jid: 'tybalt@capulet.lit', affiliation: 'none' },
                ],
                kept: [{ jid: 'rosaline@capulet.lit', affiliation: 'outcast', asked: 'member' }],
            });
            expect(
                sets
                    .map((iq) =>
                        sizzle('item', iq).map((i) => `${i.getAttribute('jid')} ${i.getAttribute('affiliation')}`),
                    )
                    .flat()
                    .sort(),
            ).toEqual(['paris@verona.lit member', 'tybalt@capulet.lit none']);
        }),
    );
});

describe('The MUC Affiliations API', function () {
    it(
        'can be used to set affiliations in MUCs without having to join them first',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            const user_jid = 'annoyingguy@montague.lit';
            const muc_jid = 'lounge@montague.lit';
            await mock.openAndEnterMUC(_converse, muc_jid, 'romeo');
            const presence = stx`
                <presence from="lounge@montague.lit/annoyingGuy"
                        id="27C55F89-1C6A-459A-9EB5-77690145D624"
                        to="romeo@montague.lit/desktop"
                        xmlns="jabber:client">
                    <x xmlns="http://jabber.org/protocol/muc#user"/>
                    <item jid="${user_jid}" affiliation="member" role="participant"/>
                </presence>`;
            _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, presence));

            api.rooms.affiliations.set(muc_jid, { jid: user_jid, affiliation: 'outcast', reason: 'Ban hammer!' });

            const iq = _converse.api.connection.get().IQ_stanzas.pop();
            expect(iq).toEqualStanza(stx`
                <iq id="${iq.getAttribute('id')}" to="lounge@montague.lit" type="set" xmlns="jabber:client">
                    <query xmlns="http://jabber.org/protocol/muc#admin">
                        <item affiliation="outcast" jid="${user_jid}">
                            <reason>Ban hammer!</reason>
                        </item>
                    </query>
                </iq>`);
        }),
    );
});
