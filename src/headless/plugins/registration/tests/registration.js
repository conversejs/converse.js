import mock from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

const FRAMING = 'urn:ietf:params:xml:ns:xmpp-framing';

/**
 * A websocket that answers as an XMPP server offering in-band registration
 * with a data form, so that the stanzas are parsed by a browser's DOM as on a
 * live server. Every message it gets is kept in `sent`.
 */
class FakeServerSocket {
    static sent = [];

    /** @param {string} url */
    constructor(url) {
        this.url = url;
        this.protocol = 'xmpp';
        this.readyState = 0;
        setTimeout(() => {
            this.readyState = 1;
            this.onopen?.();
        });
    }

    /** @param {string} xml */
    send(xml) {
        FakeServerSocket.sent.push(xml);
        const reply = (data) => setTimeout(() => this.onmessage?.({ data }));
        if (xml.startsWith('<open')) {
            reply(`<open xmlns="${FRAMING}" id="s1" version="1.0" from="montague.lit"/>`);
            reply(
                '<stream:features xmlns:stream="http://etherx.jabber.org/streams">' +
                    '<mechanisms xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><mechanism>PLAIN</mechanism></mechanisms>' +
                    '<register xmlns="http://jabber.org/features/iq-register"/></stream:features>',
            );
        } else if (xml.startsWith('<close')) {
            reply(`<close xmlns="${FRAMING}"/>`);
        } else {
            const id = xml.match(/\bid="([^"]*)"/)?.[1];
            const form = xml.includes('type="get"')
                ? '<query xmlns="jabber:iq:register"><x xmlns="jabber:x:data" type="form">' +
                  '<instructions>Choose a username and password</instructions>' +
                  '<field var="username" type="text-single"><required/></field>' +
                  '<field var="password" type="text-private"><required/></field></x></query>'
                : '';
            reply(`<iq xmlns="jabber:client" type="result" id="${id}" from="montague.lit">${form}</iq>`);
        }
    }

    close() {
        this.readyState = 3;
        setTimeout(() => this.onclose?.({ code: 1000 }));
    }
}

describe('api.account.form', function () {
    it(
        "reads the server's registration form on a browser's namespaced XML",
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            FakeServerSocket.sent = [];
            const real = globalThis.WebSocket;
            globalThis.WebSocket = /** @type {any} */ (FakeServerSocket);
            try {
                const form = await api.account.form.get({
                    domain: 'montague.lit',
                    service_url: 'wss://montague.lit/xmpp-websocket',
                    timeout: 2000,
                });
                expect(form.instructions).toBe('Choose a username and password');
                expect(form.fields.map((f) => f.var)).toEqual(['username', 'password']);

                const result = await api.account.form.submit(form.id, { username: 'romeo', password: 'a&b' });
                expect(result).toEqual({ jid: 'romeo@montague.lit' });
                expect(FakeServerSocket.sent.find((x) => x.includes('type="submit"'))).toContain(
                    '<field var="password"><value>a&amp;b</value></field>',
                );
            } finally {
                globalThis.WebSocket = real;
            }
        }),
    );
});
