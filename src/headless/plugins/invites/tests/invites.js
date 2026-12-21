import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const { sizzle, stx, u } = converse.env;

const NODE = 'urn:xmpp:invite#create-account';

/**
 * Waits for the nth request made with the ad-hoc command, counting from one.
 * @param {any} _converse
 * @param {number} n
 * @returns {Promise<Element>}
 */
function awaitRequest(_converse, n) {
    const { IQ_stanzas } = _converse.api.connection.get();
    return u.waitUntil(() => IQ_stanzas.filter((iq) => sizzle(`command[node="${NODE}"]`, iq).length)[n - 1]);
}

/**
 * Answers a request: with the content of its command, or with an error.
 * @param {any} _converse
 * @param {Element} iq
 * @param {{ status?: string, content?: any, error?: any }} answer
 */
function answer(_converse, iq, { status, content, error }) {
    const id = iq.getAttribute('id');
    _converse.api.connection.get()._dataRecv(
        mock.createRequest(
            _converse,
            error
                ? stx`<iq from="montague.lit" to="${_converse.jid}" id="${id}" type="error" xmlns="jabber:client">${error}</iq>`
                : stx`
                    <iq from="montague.lit" to="${_converse.jid}" id="${id}" type="result" xmlns="jabber:client">
                        <command xmlns="http://jabber.org/protocol/commands" node="${NODE}" sessionid="s1" status="${status}">
                            ${content}
                        </command>
                    </iq>`,
        ),
    );
}

const FORM = stx`
    <actions xmlns="http://jabber.org/protocol/commands" execute="complete"><complete/></actions>
    <x xmlns="jabber:x:data" type="form">
        <field var="FORM_TYPE" type="hidden"><value>urn:example:form</value></field>
        <field var="username" type="text-single"/>
        <field var="roster-subscription" type="boolean"/>
    </x>`;

const FORBIDDEN = stx`
    <error type="auth" xmlns="jabber:client">
        <forbidden xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/>
        <text xmlns="urn:ietf:params:xml:ns:xmpp-stanzas">Access denied</text>
    </error>`;

describe('XEP-0401 account invites', function () {
    it(
        "fills in the server's form, and returns the invite",
        mock.initConverse(converse, ['statusInitialized'], {}, async (_converse) => {
            const promise = _converse.api.invites.create({ username: 'juliet' });

            const execute = await awaitRequest(_converse, 1);
            expect(execute).toEqualStanza(stx`
                <iq id="${execute.getAttribute('id')}" to="montague.lit" type="set" xmlns="jabber:client">
                    <command xmlns="http://jabber.org/protocol/commands" node="${NODE}" action="execute"/>
                </iq>`);
            answer(_converse, execute, { status: 'executing', content: FORM });

            const submit = await awaitRequest(_converse, 2);
            expect(submit).toEqualStanza(stx`
                <iq id="${submit.getAttribute('id')}" to="montague.lit" type="set" xmlns="jabber:client">
                    <command xmlns="http://jabber.org/protocol/commands" node="${NODE}" sessionid="s1" action="complete">
                        <x xmlns="jabber:x:data" type="submit">
                            <field var="FORM_TYPE"><value>urn:example:form</value></field>
                            <field var="username"><value>juliet</value></field>
                        </x>
                    </command>
                </iq>`);
            answer(_converse, submit, {
                status: 'completed',
                content: stx`
                    <x xmlns="jabber:x:data" type="result">
                        <field var="uri"><value>xmpp:juliet@montague.lit?register;preauth=T%2BK</value></field>
                        <field var="landing-url"><value>https://montague.lit/invite/T+K</value></field>
                        <field var="expire"><value>2026-12-28T12:00:00Z</value></field>
                    </x>`,
            });

            expect(await promise).toEqual({
                uri: 'xmpp:juliet@montague.lit?register;preauth=T%2BK',
                token: 'T+K',
                jid: 'juliet@montague.lit',
                landing_url: 'https://montague.lit/invite/T+K',
                expires: '2026-12-28T12:00:00Z',
            });
        }),
    );

    it(
        'takes an invite given at once, with no form and no username reserved',
        mock.initConverse(converse, ['statusInitialized'], {}, async (_converse) => {
            const promise = _converse.api.invites.create({ username: 'juliet' });
            answer(_converse, await awaitRequest(_converse, 1), {
                status: 'completed',
                content: stx`
                    <x xmlns="jabber:x:data" type="result">
                        <field var="uri"><value>xmpp:montague.lit?register;preauth=TOKEN</value></field>
                    </x>`,
            });
            expect(await promise).toEqual({
                uri: 'xmpp:montague.lit?register;preauth=TOKEN',
                token: 'TOKEN',
                jid: null,
                landing_url: null,
                expires: null,
            });
        }),
    );

    it(
        'rejects with the condition when the server refuses, before or after the form',
        mock.initConverse(converse, ['statusInitialized'], {}, async (_converse) => {
            const at_once = _converse.api.invites.create();
            answer(_converse, await awaitRequest(_converse, 1), { error: FORBIDDEN });
            await expect(at_once).rejects.toMatchObject({ name: 'forbidden', text: 'Access denied' });

            const after_form = _converse.api.invites.create({ username: 'juliet' });
            answer(_converse, await awaitRequest(_converse, 2), { status: 'executing', content: FORM });
            answer(_converse, await awaitRequest(_converse, 3), { error: FORBIDDEN });
            await expect(after_form).rejects.toMatchObject({ name: 'forbidden', text: 'Access denied' });

            // An error stanza with no <error> in it
            const malformed = _converse.api.invites.create();
            answer(_converse, await awaitRequest(_converse, 4), { error: stx`<other xmlns="urn:example"/>` });
            await expect(malformed).rejects.toThrow('montague.lit refused the command, without saying why');
        }),
    );

    it(
        "says which fields it can't fill in, and when no invite was given",
        mock.initConverse(converse, ['statusInitialized'], {}, async (_converse) => {
            const no_username = _converse.api.invites.create();
            answer(_converse, await awaitRequest(_converse, 1), {
                status: 'executing',
                content: stx`
                    <x xmlns="jabber:x:data" type="form">
                        <field var="username" type="text-single"><required/></field>
                    </x>`,
            });
            await expect(no_username).rejects.toMatchObject({
                code: 'fields-required',
                message: 'montague.lit needs more to create an invite: username',
            });

            const no_invite = _converse.api.invites.create();
            answer(_converse, await awaitRequest(_converse, 2), {
                status: 'completed',
                content: stx`<note xmlns="http://jabber.org/protocol/commands" type="error">Not today</note>`,
            });
            await expect(no_invite).rejects.toMatchObject({
                code: 'no-invite',
                message: "montague.lit didn't give an invite: Not today",
            });
        }),
    );
});
