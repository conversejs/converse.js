import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { Strophe, sizzle, u } = converse.env;

describe('Groupchats', function () {
    describe('The auto_register_muc_nickname option', function () {
        it(
            'allows you to automatically register your nickname when joining a room',
            mock.initConverse(
                converse,
                ['chatBoxesFetched'],
                { 'auto_register_muc_nickname': true },
                async function (_converse) {
                    const nick = 'romeo';
                    const muc_jid = 'coven@chat.shakespeare.lit';
                    await mock.openAndEnterMUC(_converse, muc_jid, nick);

                    const IQ_stanzas = _converse.api.connection.get().IQ_stanzas;
                    let stanza = await u.waitUntil(() =>
                        IQ_stanzas.find(
                            (iq) => sizzle(`iq[type="get"] query[xmlns="${Strophe.NS.MUC_REGISTER}"]`, iq).length,
                        ),
                    );

                    expect(stanza).toEqualStanza(
                        stx`<iq to="${muc_jid}"
                        type="get"
                        xmlns="jabber:client"
                        id="${stanza.getAttribute('id')}"><query xmlns="jabber:iq:register"/></iq>`,
                    );

                    _converse.api.connection.get()._dataRecv(
                        mock.createRequest(
                            _converse,
                            stx`<iq from="${muc_jid}"
                        id="${stanza.getAttribute('id')}"
                        to="${_converse.session.get('jid')}"
                        xmlns="jabber:client"
                        type="result">
                    <query xmlns='jabber:iq:register'>
                        <x xmlns='jabber:x:data' type='form'>
                            <field
                                type='hidden'
                                var='FORM_TYPE'>
                                <value>http://jabber.org/protocol/muc#register</value>
                            </field>
                            <field
                                label='Desired Nickname'
                                type='text-single'
                                var='muc#register_roomnick'>
                                <required/>
                            </field>
                        </x>
                    </query>
                </iq>`,
                        ),
                    );

                    stanza = await u.waitUntil(() =>
                        IQ_stanzas.find(
                            (iq) => sizzle(`iq[type="set"] query[xmlns="${Strophe.NS.MUC_REGISTER}"]`, iq).length,
                        ),
                    );

                    expect(stanza).toEqualStanza(
                        stx`<iq xmlns="jabber:client" to="${muc_jid}" type="set" id="${stanza.getAttribute('id')}">
                    <query xmlns="jabber:iq:register">
                        <x xmlns="jabber:x:data" type="submit">
                            <field var="FORM_TYPE"><value>http://jabber.org/protocol/muc#register</value></field>
                            <field var="muc#register_roomnick"><value>romeo</value></field>
                        </x>
                    </query>
                </iq>`,
                    );
                },
            ),
        );

        it(
            'leaves no unhandled rejection when the room refuses the registration',
            mock.initConverse(
                converse,
                ['chatBoxesFetched'],
                { 'auto_register_muc_nickname': true },
                async function (_converse) {
                    const unhandled = vi.fn((ev) => ev.preventDefault());
                    window.addEventListener('unhandledrejection', unhandled);
                    onTestFinished(() => window.removeEventListener('unhandledrejection', unhandled));

                    const muc_jid = 'coven@chat.shakespeare.lit';
                    const connection = _converse.api.connection.get();
                    await mock.openAndEnterMUC(_converse, muc_jid, 'romeo');

                    const query = (type) =>
                        u.waitUntil(() =>
                            connection.IQ_stanzas.find(
                                (iq) =>
                                    sizzle(`iq[type="${type}"] query[xmlns="${Strophe.NS.MUC_REGISTER}"]`, iq).length,
                            ),
                        );
                    const form = await query('get');
                    connection._dataRecv(
                        mock.createRequest(
                            _converse,
                            stx`<iq from="${muc_jid}" id="${form.getAttribute('id')}" type="result"
                                    to="${_converse.session.get('jid')}" xmlns="jabber:client">
                                <query xmlns="jabber:iq:register"/>
                            </iq>`,
                        ),
                    );
                    // The room was destroyed since it sent the form.
                    const submitted = await query('set');
                    connection._dataRecv(
                        mock.createRequest(
                            _converse,
                            stx`<iq from="${muc_jid}" id="${submitted.getAttribute('id')}" type="error"
                                    to="${_converse.session.get('jid')}" xmlns="jabber:client">
                                <error type="cancel">
                                    <item-not-found xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/>
                                </error>
                            </iq>`,
                        ),
                    );
                    // The browser reports an unhandled rejection in a later task.
                    await new Promise((resolve) => setTimeout(resolve, 50));
                    expect(unhandled).not.toHaveBeenCalled();
                },
            ),
        );

        it(
            'allows you to automatically deregister your nickname when closing a room',
            mock.initConverse(
                converse,
                ['chatBoxesFetched'],
                { 'auto_register_muc_nickname': 'unregister' },
                async function (_converse) {
                    const muc_jid = 'coven@chat.shakespeare.lit';
                    const room = await mock.openAndEnterMUC(_converse, muc_jid, 'romeo');

                    let stanza = await u.waitUntil(() =>
                        _converse.api.connection
                            .get()
                            .IQ_stanzas.filter(
                                (iq) =>
                                    sizzle(`iq[to="${muc_jid}"][type="get"] query[xmlns="jabber:iq:register"]`, iq)
                                        .length,
                            )
                            .pop(),
                    );
                    let result = stx`<iq from="${room.get('jid')}"
                        id="${stanza.getAttribute('id')}"
                        to="${_converse.bare_jid}"
                        type="result"
                        xmlns="jabber:client">
                    <query xmlns="jabber:iq:register">
                        <x xmlns="jabber:x:data" type="form">
                            <field label="Desired Nickname"
                                   type="text-single"
                                   var="muc#register_roomnick">
                                <required/>
                            </field>
                        </x>
                    </query>
                </iq>`;
                    _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, result));
                    await u.waitUntil(() =>
                        _converse.api.connection
                            .get()
                            .IQ_stanzas.filter(
                                (iq) =>
                                    sizzle(`iq[to="${muc_jid}"][type="set"] query[xmlns="jabber:iq:register"]`, iq)
                                        .length,
                            )
                            .pop(),
                    );

                    _converse.api.connection.get().IQ_stanzas = [];
                    room.close();

                    stanza = await u.waitUntil(() =>
                        _converse.api.connection
                            .get()
                            .IQ_stanzas.filter(
                                (iq) =>
                                    sizzle(`iq[to="${muc_jid}"][type="set"] query[xmlns="jabber:iq:register"]`, iq)
                                        .length,
                            )
                            .pop(),
                    );
                    expect(stanza).toEqualStanza(
                        stx`<iq id="${stanza.getAttribute('id')}" to="${muc_jid}" type="set" xmlns="jabber:client">
                    <query xmlns="jabber:iq:register"><remove/></query>
                </iq>`,
                    );

                    result = stx`<iq from="${room.get('jid')}"
                        id="${stanza.getAttribute('id')}"
                        to="${_converse.bare_jid}"
                        type="result"
                        xmlns="jabber:client">
                    <query xmlns="jabber:iq:register"></query>
                </iq>`;
                    _converse.api.connection.get()._dataRecv(mock.createRequest(_converse, result));
                },
            ),
        );
    });
});
