import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, sizzle, stx, u } = converse.env;

const MUC_JID = 'lounge@montague.lit';

/**
 * Answers the next request for the groupchat's configuration form.
 * @param {object} _converse
 */
async function answerConfigForm(_converse) {
    const stanzas = _converse.api.connection.get().IQ_stanzas;
    const iq = await u.waitUntil(() =>
        stanzas
            .filter(
                (s) => s.getAttribute('type') === 'get' && sizzle(`query[xmlns="${Strophe.NS.MUC_OWNER}"]`, s).length,
            )
            .pop(),
    );
    stanzas.splice(stanzas.indexOf(iq), 1);
    _converse.api.connection.get()._dataRecv(
        mock.createRequest(
            _converse,
            stx`<iq xmlns="jabber:client" type="result" from="${MUC_JID}" to="romeo@montague.lit/orchard" id="${iq.getAttribute('id')}">
                <query xmlns="${Strophe.NS.MUC_OWNER}">
                    <x xmlns="${Strophe.NS.XFORM}" type="form">
                        <field var="FORM_TYPE" type="hidden"><value>http://jabber.org/protocol/muc#roomconfig</value></field>
                        <field var="muc#roomconfig_roomname" type="text-single"><value>Lounge</value></field>
                        <field var="muc#roomconfig_roomdesc" type="text-single"/>
                        <field var="muc#roomconfig_membersonly" type="boolean"><value>false</value></field>
                        <field var="muc#roomconfig_whois" type="list-single">
                            <option label="Moderators Only"><value>moderators</value></option>
                            <option label="Anyone"><value>anyone</value></option>
                        </field>
                    </x>
                </query>
            </iq>`,
        ),
    );
}

describe("A groupchat's configuration", function () {
    it(
        'takes the settings read from a groupchat as they are, unset ones too',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            const reading = api.rooms.config.get(MUC_JID);
            await answerConfigForm(_converse);
            const { settings } = await reading;
            expect(settings).toEqual({ roomname: 'Lounge', roomdesc: null, membersonly: false, whois: null });

            const setting = api.rooms.config.set(MUC_JID, settings, { dry_run: true });
            await answerConfigForm(_converse);
            expect((await setting).changes).toEqual([]);
        }),
    );

    it(
        "refuses a setting the form doesn't have, or a value it doesn't take, and sends nothing",
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            const setting = api.rooms.config.set(MUC_JID, { membersonly: true, members_only: true, whois: 'everyone' });
            await answerConfigForm(_converse);
            await expect(setting).rejects.toMatchObject({
                name: 'RoomSettingsError',
                problems: [
                    `"members_only" isn't one of this groupchat's settings`,
                    `"whois" takes "moderators", "anyone", not "everyone"`,
                ],
            });
            const stanzas = _converse.api.connection.get().IQ_stanzas;
            expect(
                stanzas.filter(
                    (s) =>
                        s.getAttribute('type') === 'set' && sizzle(`query[xmlns="${Strophe.NS.MUC_OWNER}"]`, s).length,
                ),
            ).toEqual([]);
        }),
    );
});
