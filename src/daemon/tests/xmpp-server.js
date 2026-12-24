/**
 * Just enough of an XMPP server on a websocket (RFC 7395) to register
 * accounts on: stream features, the in-band registration form (XEP-0077) and
 * invite tokens (XEP-0445). It parses stanzas with regular expressions, which
 * is enough for what a registration sends.
 */
import { WebSocketServer } from 'ws';

const FRAMING = 'urn:ietf:params:xml:ns:xmpp-framing';
const STANZAS = 'urn:ietf:params:xml:ns:xmpp-stanzas';

/** The CAPTCHA image a "captcha" form carries (XEP-0231), and the text it shows. */
export const CAPTCHA_IMAGE = 'iVBORw0KGgo=';
export const CAPTCHA_ANSWER = 'W1ND';

/**
 * @typedef {Object} ServerOptions
 * @property {string} [domain]
 * @property {'legacy'|'xform'|'captcha'|'email'} [form] - The registration form it offers. "email"
 *  is a data form that requires an email address too.
 * @property {string[]} [tokens] - The invite tokens it takes, once each. Without them, it doesn't
 *  take tokens.
 * @property {boolean} [invite_only] - Whether it refuses a registration without a token
 * @property {boolean} [ibr] - Whether it offers in-band registration at all. Defaults to true.
 * @property {string[]} [urls] - Web pages to register at instead (XEP-0066), which a legacy form names
 */

/**
 * Starts the server on a free port of localhost.
 * @param {ServerOptions} [options]
 */
export async function startServer({
    domain = 'montague.lit',
    form = 'legacy',
    tokens,
    invite_only = false,
    ibr = true,
    urls = [],
} = {}) {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, handleProtocols: () => 'xmpp' });
    await new Promise((resolve) => wss.once('listening', resolve));
    const { port } = /** @type {import('node:net').AddressInfo} */ (wss.address());

    /** The accounts registered, by username, with their passwords. */
    const accounts = new Map();
    /** Every stanza received, for specs to assert on. */
    const received = [];
    const unused = new Set(tokens ?? []);

    wss.on('connection', (ws) => {
        let invited = false;
        const send = (xml) => ws.send(xml);
        const result = (id, inner = '') =>
            send(`<iq xmlns="jabber:client" type="result" id="${id}" from="${domain}">${inner}</iq>`);
        const error = (id, type, condition, text) =>
            send(
                `<iq xmlns="jabber:client" type="error" id="${id}" from="${domain}"><error type="${type}">` +
                    `<${condition} xmlns="${STANZAS}"/>${text ? `<text xmlns="${STANZAS}">${text}</text>` : ''}</error></iq>`,
            );

        ws.on('message', (data) => {
            const xml = String(data);
            received.push(xml);
            if (xml.startsWith('<open')) {
                send(`<open xmlns="${FRAMING}" id="s1" version="1.0" from="${domain}"/>`);
                send(
                    '<stream:features xmlns:stream="http://etherx.jabber.org/streams">' +
                        '<mechanisms xmlns="urn:ietf:params:xml:ns:xmpp-sasl"><mechanism>PLAIN</mechanism></mechanisms>' +
                        (ibr ? '<register xmlns="http://jabber.org/features/iq-register"/>' : '') +
                        (tokens ? '<register xmlns="urn:xmpp:ibr-token:0"/>' : '') +
                        '</stream:features>',
                );
                return;
            }
            if (xml.startsWith('<close')) {
                send(`<close xmlns="${FRAMING}"/>`);
                ws.close();
                return;
            }
            const id = xml.match(/\bid="([^"]*)"/)?.[1];
            const type = xml.match(/<iq[^>]*\btype="([^"]*)"/)?.[1];
            const preauth = xml.match(/<preauth[^>]*\btoken="([^"]*)"/);
            if (preauth) {
                if (!tokens) return error(id, 'cancel', 'service-unavailable');
                if (!unused.has(preauth[1])) {
                    return error(id, 'cancel', 'item-not-found', 'The token provided is either invalid or expired.');
                }
                invited = preauth[1];
                return result(id);
            }
            if (!xml.includes('jabber:iq:register')) return error(id, 'cancel', 'service-unavailable');
            if (!ibr) return error(id, 'cancel', 'service-unavailable');

            if (type === 'get') return result(id, registrationForm(form, urls));

            const username = fieldValue(xml, 'username');
            const password = fieldValue(xml, 'password');
            if (invite_only && !invited) return error(id, 'auth', 'forbidden', 'Access denied by service policy');
            if (
                form === 'captcha' &&
                (fieldValue(xml, 'ocr') !== CAPTCHA_ANSWER || fieldValue(xml, 'challenge') !== '4501')
            ) {
                return error(id, 'modify', 'not-acceptable', 'Incorrect CAPTCHA submit');
            }
            if (form === 'email' && !fieldValue(xml, 'email')) return error(id, 'modify', 'not-acceptable');
            if (!username || !password) return error(id, 'modify', 'bad-request');
            if (accounts.has(username)) return error(id, 'cancel', 'conflict', 'User already exists');

            accounts.set(username, password);
            if (invited) unused.delete(invited);
            return result(id);
        });
    });

    return {
        url: `ws://127.0.0.1:${port}/xmpp-websocket`,
        accounts,
        received,
        stop: () => new Promise((resolve) => wss.close(resolve)),
        /** Closes every open stream in the exact form Strophe looks for, and leaves the socket to the client. */
        closeStreams: () => wss.clients.forEach((ws) => ws.send(`<close xmlns="${FRAMING}" />`)),
        /** Ends every open stream, as a server or network that drops them. */
        drop: () => wss.clients.forEach((ws) => ws.terminate()),
    };
}

/**
 * A field's value, from a legacy form (`<username>`) or a data form.
 * @param {string} xml
 * @param {string} name
 */
function fieldValue(xml, name) {
    const unescape = (s) =>
        s
            .replace(/&lt;/g, '<')
            .replace(/&gt;/g, '>')
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, '&');
    const value =
        xml.match(new RegExp(`<field[^>]*var="${name}"[^>]*>\\s*<value>([^<]*)</value>`))?.[1] ??
        xml.match(new RegExp(`<${name}>([^<]*)</${name}>`))?.[1];
    return value === undefined ? undefined : unescape(value);
}

/**
 * @param {ServerOptions['form']} form
 * @param {string[]} urls
 */
function registrationForm(form, urls) {
    const field = (name, type = 'text-single', required = true) =>
        `<field var="${name}" type="${type}">${required ? '<required/>' : ''}</field>`;
    if (form === 'legacy') {
        return (
            '<query xmlns="jabber:iq:register"><instructions>Choose a username and password</instructions>' +
            '<username/><password/>' +
            (urls.length ? `<x xmlns="jabber:x:oob">${urls.map((u) => `<url>${u}</url>`).join('')}</x>` : '') +
            '</query>'
        );
    }
    const extra = {
        xform: '<field var="token" type="hidden"><value>keep-me</value></field>',
        email: field('email'),
        captcha:
            '<field var="challenge" type="hidden"><value>4501</value></field>' +
            '<field var="ocr" type="text-single"><media xmlns="urn:xmpp:media-element">' +
            '<uri type="image/png">cid:sha1+abc@bob.xmpp.org</uri></media><required/></field>',
    }[form];
    return (
        '<query xmlns="jabber:iq:register"><x xmlns="jabber:x:data" type="form">' +
        '<field var="FORM_TYPE" type="hidden"><value>jabber:iq:register</value></field>' +
        field('username') +
        field('password', 'text-private') +
        extra +
        '</x>' +
        (form === 'captcha'
            ? `<data xmlns="urn:xmpp:bob" cid="sha1+abc@bob.xmpp.org" type="image/png">${CAPTCHA_IMAGE}</data>`
            : '') +
        '</query>'
    );
}
