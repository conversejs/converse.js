/**
 * In-band registration (XEP-0077) on a connection of its own, with an
 * invite token (XEP-0445) if one is given.
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import log from '@converse/log';
import converse from '../../shared/api/public.js';
import { RegistrationError } from '../../shared/errors.js';

const { Strophe, stx, u } = converse.env;

const NS_PARS = 'urn:xmpp:pars:0';
const NS_CAPTCHA = 'urn:xmpp:captcha';
const NS_BOB = 'urn:xmpp:bob';
const NS_MEDIA = 'urn:xmpp:media-element';

/** The fields a registration fills in itself. */
const OWN_FIELDS = ['username', 'password', 'FORM_TYPE'];

/** Legacy fields that describe the form rather than ask for something. */
const NOT_ASKED = ['instructions', 'registered', 'x', 'data'];

/**
 * @param {Object} options
 * @param {string} options.url - The websocket or BOSH URL
 * @param {string} options.domain
 * @param {string} options.username
 * @param {string} options.password
 * @param {string} [options.token]
 * @param {number} options.timeout - Milliseconds to wait for each answer
 */
export async function register({ url, domain, username, password, token, timeout }) {
    const conn = new Strophe.Connection(url, {});
    try {
        await openStream(conn, domain, timeout);
        if (token) await presentToken(conn, domain, token, timeout);

        const form = await getForm(conn, timeout);
        await submitForm(conn, form, username, password, timeout);
    } finally {
        conn.disconnect();
    }
}

/**
 * Opens a stream to the server without authenticating, for as long as the
 * registration takes.
 * @param {InstanceType<typeof import('strophe.js').Strophe.Connection>} conn
 * @param {string} domain
 * @param {number} timeout
 * @returns {Promise<void>}
 */
function openStream(conn, domain, timeout) {
    return new Promise((resolve, reject) => {
        const fail = (message) => {
            clearTimeout(timer);
            reject(new RegistrationError('connection-failed', message));
        };
        const timer = setTimeout(
            () => reject(new RegistrationError('timeout', `${domain} didn't open a stream in time`)),
            timeout,
        );
        // Stop after the stream features, at the point where Strophe would authenticate.
        conn.do_authentication = false;
        const connect_cb = conn._connect_cb.bind(conn);
        conn._connect_cb = (req, callback, raw) => {
            connect_cb(req, callback, raw);
            if (conn.connected && !conn.disconnecting) {
                clearTimeout(timer);
                resolve();
            }
        };
        conn.connect(domain, '', (status, condition) => {
            if (status === Strophe.Status.CONNFAIL) {
                fail(`Couldn't connect to ${domain}${condition ? `: ${condition}` : ''}`);
            } else if (status === Strophe.Status.DISCONNECTED && !conn.connected) {
                fail(`${domain} closed the connection`);
            }
        });
    });
}

/**
 * Sends an IQ on a stream that isn't authenticated, where Strophe's `sendIQ`
 * doesn't hear the answer.
 * @param {InstanceType<typeof import('strophe.js').Strophe.Connection>} conn
 * @param {Element} iq
 * @param {number} timeout
 * @returns {Promise<Element>}
 */
function sendIQ(conn, iq, timeout) {
    return new Promise((resolve, reject) => {
        const id = iq.getAttribute('id');
        const handler = conn._addSysHandler(
            (stanza) => {
                clearTimeout(timer);
                resolve(stanza);
                return false;
            },
            null,
            'iq',
            null,
            id,
        );
        const timer = setTimeout(() => {
            conn.deleteHandler(handler);
            reject(new RegistrationError('timeout', "The server didn't answer in time"));
        }, timeout);
        conn.send(iq);
    });
}

/**
 * @param {Element} stanza - An IQ of type "error"
 * @returns {{ condition: string|undefined, text: string|undefined }}
 */
function parseError(stanza) {
    const error = stanza.querySelector('error');
    const condition = Array.from(error?.children ?? []).find(
        (el) => el.namespaceURI === Strophe.NS.STANZAS && el.localName !== 'text',
    )?.localName;
    const text = error?.querySelector('text')?.textContent || undefined;
    return { condition, text };
}

/**
 * @param {string} message
 * @param {string} [text] - What the server said, if anything
 */
const withText = (message, text) => (text ? `${message}: ${text}` : message);

/**
 * Presents an invite token, as XEP-0445 specifies, before registering.
 * @param {InstanceType<typeof import('strophe.js').Strophe.Connection>} conn
 * @param {string} domain
 * @param {string} token
 * @param {number} timeout
 */
async function presentToken(conn, domain, token, timeout) {
    const iq = stx`
        <iq type="set" to="${domain}" id="${u.getUniqueId()}" xmlns="jabber:client">
            <preauth xmlns="${NS_PARS}" token="${token}"/>
        </iq>`.tree();
    const result = await sendIQ(conn, iq, timeout);
    if (result.getAttribute('type') === 'error') {
        const { condition, text } = parseError(result);
        const unsupported = ['service-unavailable', 'feature-not-implemented'].includes(condition);
        throw new RegistrationError(
            'invalid-token',
            withText(
                unsupported
                    ? `${domain} doesn't take invite tokens`
                    : `${domain} didn't accept the invite token (${condition ?? 'no reason given'})`,
                text,
            ),
        );
    }
}

/**
 * @typedef {Object} RegistrationForm
 * @property {'legacy'|'xform'} kind
 * @property {Element[]} [hidden] - A data form's hidden fields, sent back as they came
 */

/**
 * Asks the server which fields a registration takes.
 * @param {InstanceType<typeof import('strophe.js').Strophe.Connection>} conn
 * @param {number} timeout
 * @returns {Promise<RegistrationForm>}
 */
async function getForm(conn, timeout) {
    const iq = stx`
        <iq type="get" id="${u.getUniqueId()}" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.REGISTER}"/>
        </iq>`.tree();
    const result = await sendIQ(conn, iq, timeout);
    if (result.getAttribute('type') === 'error') throw refusal(parseError(result));

    const query = result.querySelector(`query[xmlns="${Strophe.NS.REGISTER}"]`);
    if (!query) throw new RegistrationError('unsupported', "The server doesn't support in-band registration");

    const x = Array.from(query.children).find((el) => el.localName === 'x' && el.namespaceURI === Strophe.NS.XFORM);
    if (x) {
        const fields = Array.from(x.querySelectorAll(':scope > field'));
        const form_type = fields
            .find((f) => f.getAttribute('var') === 'FORM_TYPE')
            ?.querySelector('value')?.textContent;
        const has_bob = Array.from(query.children).some((c) => c.namespaceURI === NS_BOB);
        const has_media = fields.some((f) => Array.from(f.children).some((c) => c.namespaceURI === NS_MEDIA));
        const has_challenge = fields.some((f) => f.getAttribute('var') === 'challenge');
        // A server that asks for a CAPTCHA checks it, even for an invited registration (ejabberd does).
        if (form_type === NS_CAPTCHA || has_bob || has_media || has_challenge) {
            throw new RegistrationError('captcha-required', 'The server wants a CAPTCHA solved to register');
        }
        const hidden = fields.filter((f) => f.getAttribute('type') === 'hidden');
        const missing = fields
            .filter((f) => f.getAttribute('type') !== 'hidden' && f.getAttribute('type') !== 'fixed')
            .filter((f) => f.querySelector(':scope > required'))
            .map((f) => f.getAttribute('var'))
            .filter((name) => !OWN_FIELDS.includes(name));
        if (missing.length) throw fieldsRequired(missing);
        return { kind: 'xform', hidden };
    }

    // In the legacy form, every field the server lists is one it wants, but
    // servers list some, such as "email", that they don't need.
    const listed = Array.from(query.children).map((el) => el.localName);
    if (!listed.includes('username') || !listed.includes('password')) {
        const missing = listed.filter((name) => !NOT_ASKED.includes(name) && !OWN_FIELDS.includes(name));
        if (missing.length) throw fieldsRequired(missing);
        throw new RegistrationError('unsupported', "The server's registration form asks for no username and password");
    }
    return { kind: 'legacy' };
}

/** @param {string[]} fields */
function fieldsRequired(fields) {
    return new RegistrationError(
        'fields-required',
        `The server wants more than a username and password to register: ${fields.join(', ')}`,
        { fields },
    );
}

/**
 * @param {InstanceType<typeof import('strophe.js').Strophe.Connection>} conn
 * @param {RegistrationForm} form
 * @param {string} username
 * @param {string} password
 * @param {number} timeout
 */
async function submitForm(conn, form, username, password, timeout) {
    const id = u.getUniqueId();
    const iq =
        form.kind === 'xform'
            ? stx`
                <iq type="set" id="${id}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        <x xmlns="${Strophe.NS.XFORM}" type="submit">
                            <field var="FORM_TYPE"><value>${Strophe.NS.REGISTER}</value></field>
                            ${(form.hidden ?? [])
                                .filter((f) => f.getAttribute('var') !== 'FORM_TYPE')
                                .map(
                                    (f) =>
                                        stx`<field var="${f.getAttribute('var')}"><value>${f.querySelector('value')?.textContent ?? ''}</value></field>`,
                                )}
                            <field var="username"><value>${username}</value></field>
                            <field var="password"><value>${password}</value></field>
                        </x>
                    </query>
                </iq>`.tree()
            : stx`
                <iq type="set" id="${id}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        <username>${username}</username>
                        <password>${password}</password>
                    </query>
                </iq>`.tree();
    const result = await sendIQ(conn, iq, timeout);
    if (result.getAttribute('type') === 'error') throw refusal(parseError(result));
    log.debug(`converse-registration: registered ${username}`);
}

/**
 * The error for a server's refusal of a registration.
 * @param {{ condition: string|undefined, text: string|undefined }} error
 */
function refusal({ condition, text }) {
    switch (condition) {
        case 'conflict':
            return new RegistrationError('conflict', withText('The account exists already', text));
        case 'not-acceptable':
        case 'bad-request':
        case 'jid-malformed':
            return new RegistrationError(
                'not-acceptable',
                withText("The server didn't accept the username or password", text),
            );
        case 'not-allowed':
        case 'forbidden':
        case 'not-authorized':
        case 'registration-required':
            return new RegistrationError('not-allowed', withText("The server doesn't allow this registration", text));
        case 'resource-constraint':
        case 'policy-violation':
            return new RegistrationError(
                'rate-limited',
                withText('The server allows no more registrations from here for now', text),
            );
        case 'service-unavailable':
        case 'feature-not-implemented':
            return new RegistrationError(
                'unsupported',
                withText("The server doesn't support in-band registration", text),
            );
        default:
            return new RegistrationError(
                'failed',
                withText(`The registration failed (${condition ?? 'no reason given'})`, text),
            );
    }
}
