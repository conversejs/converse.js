/**
 * In-band registration (XEP-0077) on a connection of its own, with an
 * invite token (XEP-0445) if one is given. A form that was fetched keeps its
 * connection open until it's submitted or closed, since a server ties the
 * form, and an accepted invite, to the stream it came on.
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
const NS_OOB = 'jabber:x:oob';

/** Legacy elements that describe the form rather than ask for something. */
const NOT_ASKED = ['instructions', 'registered', 'x', 'data'];

/**
 * @typedef {InstanceType<typeof import('strophe.js').Strophe.Connection>} StropheConnection
 *
 * @typedef {Object} Session - A fetched form, and the stream it came on
 * @property {StropheConnection} conn
 * @property {string} domain
 * @property {number} timeout
 * @property {'legacy'|'xform'} kind
 * @property {{ var: string, value: string }[]} hidden - A data form's hidden fields, sent back as they came
 */

/** @type {Map<string, Session>} */
const sessions = new Map();

/**
 * Opens a stream to the server, presents the invite token if there is one,
 * and fetches the registration form. The stream stays open for
 * {@link submitForm} or {@link closeForm}.
 * @param {Object} options
 * @param {string} options.url - The websocket or BOSH URL
 * @param {string} options.domain
 * @param {string} [options.token]
 * @param {number} options.timeout - Milliseconds to wait for each answer
 * @returns {Promise<import('./types').RegistrationForm>}
 */
export async function openForm({ url, domain, token, timeout }) {
    const conn = new Strophe.Connection(url, {});
    try {
        await openStream(conn, domain, timeout);
        if (token) await presentToken(conn, domain, token, timeout);
        const { form, kind, hidden } = await getForm(conn, domain, timeout);
        sessions.set(form.id, { conn, domain, timeout, kind, hidden });
        return form;
    } catch (e) {
        conn.disconnect();
        throw e;
    }
}

/**
 * Submits a fetched form with the values given, by field name. A data
 * form's hidden fields are sent back as they came. Once the account is
 * registered, the stream is closed. If the server refuses, it stays open, so
 * that the form can be submitted again with other values.
 * @param {string} id - The form's id
 * @param {Record<string, string>} values
 * @returns {Promise<import('./types').RegistrationResult>}
 */
export async function submitForm(id, values) {
    const session = sessions.get(id);
    if (!session) throw new RegistrationError('failed', 'No such registration form, or it was closed');
    const { conn, domain, timeout, kind, hidden } = session;
    if (!values.username) throw new TypeError('A username is needed to register an account');

    const fields = Object.entries(values).filter(([name]) => name !== 'FORM_TYPE');
    const iq =
        kind === 'xform'
            ? stx`
                <iq type="set" id="${u.getUniqueId()}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        <x xmlns="${Strophe.NS.XFORM}" type="submit">
                            <field var="FORM_TYPE"><value>${Strophe.NS.REGISTER}</value></field>
                            ${hidden
                                .filter((f) => !Object.hasOwn(values, f.var))
                                .map((f) => stx`<field var="${f.var}"><value>${f.value}</value></field>`)}
                            ${fields.map(([name, value]) => stx`<field var="${name}"><value>${value}</value></field>`)}
                        </x>
                    </query>
                </iq>`.tree()
            : stx`
                <iq type="set" id="${u.getUniqueId()}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        ${fields.map(([name, value]) => stx`<${name}>${value}</${name}>`)}
                    </query>
                </iq>`.tree();
    let result;
    try {
        result = await sendIQ(conn, iq, timeout);
    } catch (e) {
        closeForm(id);
        throw e;
    }
    if (result.getAttribute('type') === 'error') throw refusal(parseError(result));

    closeForm(id);
    const jid = `${values.username}@${domain}`.toLowerCase();
    log.debug(`converse-registration: registered ${jid}`);
    return { jid };
}

/**
 * Closes a fetched form's stream without registering. Closing one that's
 * closed already does nothing.
 * @param {string} id - The form's id
 */
export function closeForm(id) {
    sessions.get(id)?.conn.disconnect();
    sessions.delete(id);
}

/**
 * Opens a stream to the server without authenticating, for as long as the
 * registration takes.
 * @param {StropheConnection} conn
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
 * @param {StropheConnection} conn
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
 * @param {StropheConnection} conn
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
 * Asks the server which fields a registration takes.
 * @param {StropheConnection} conn
 * @param {string} domain
 * @param {number} timeout
 * @returns {Promise<{ form: import('./types').RegistrationForm, kind: Session['kind'], hidden: Session['hidden'] }>}
 */
async function getForm(conn, domain, timeout) {
    const iq = stx`
        <iq type="get" id="${u.getUniqueId()}" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.REGISTER}"/>
        </iq>`.tree();
    const result = await sendIQ(conn, iq, timeout);
    if (result.getAttribute('type') === 'error') throw refusal(parseError(result));

    const query = result.querySelector(`query[xmlns="${Strophe.NS.REGISTER}"]`);
    if (!query) throw new RegistrationError('unsupported', "The server doesn't support in-band registration");

    const children = Array.from(query.children);
    const urls = children
        .filter((el) => el.localName === 'x' && el.namespaceURI === NS_OOB)
        .flatMap((x) => Array.from(x.querySelectorAll('url')).map((url) => url.textContent));
    const x = children.find((el) => el.localName === 'x' && el.namespaceURI === Strophe.NS.XFORM);
    const base = { id: u.getUniqueId(), domain, urls };

    if (x) {
        const fields = Array.from(x.querySelectorAll(':scope > field'));
        const form_type = fields
            .find((f) => f.getAttribute('var') === 'FORM_TYPE')
            ?.querySelector('value')?.textContent;
        const bob = new Map(
            children
                .filter((c) => c.localName === 'data' && c.namespaceURI === NS_BOB)
                .map((d) => [d.getAttribute('cid'), `data:${d.getAttribute('type')};base64,${d.textContent.trim()}`]),
        );
        const has_media = fields.some((f) => Array.from(f.children).some((c) => c.namespaceURI === NS_MEDIA));
        const has_challenge = fields.some((f) => f.getAttribute('var') === 'challenge');
        const hidden = fields
            .filter((f) => f.getAttribute('type') === 'hidden' && f.getAttribute('var') !== 'FORM_TYPE')
            .map((f) => ({ var: f.getAttribute('var'), value: f.querySelector('value')?.textContent ?? '' }));
        return {
            kind: 'xform',
            hidden,
            form: {
                ...base,
                title: x.querySelector(':scope > title')?.textContent ?? undefined,
                instructions: x.querySelector(':scope > instructions')?.textContent ?? undefined,
                captcha: form_type === NS_CAPTCHA || bob.size > 0 || has_media || has_challenge,
                fields: fields.filter((f) => f.getAttribute('type') !== 'hidden').map((f) => parseField(f, bob)),
            },
        };
    }

    // Every field a legacy form lists is one the server requires (XEP-0077).
    const listed = children.filter((el) => !NOT_ASKED.includes(el.localName));
    return {
        kind: 'legacy',
        hidden: [],
        form: {
            ...base,
            instructions: children.find((el) => el.localName === 'instructions')?.textContent ?? undefined,
            captcha: false,
            fields: listed.map((el) => ({
                var: el.localName,
                type: el.localName === 'password' ? 'text-private' : 'text-single',
                required: true,
                ...(el.textContent ? { value: el.textContent } : {}),
            })),
        },
    };
}

/**
 * A data form's field, as plain data.
 * @param {Element} field
 * @param {Map<string, string>} bob - Data URIs of the form's XEP-0231 data, by cid
 * @returns {import('./types').RegistrationField}
 */
function parseField(field, bob) {
    const values = Array.from(field.querySelectorAll(':scope > value')).map((v) => v.textContent);
    const options = Array.from(field.querySelectorAll(':scope > option')).map((o) => ({
        label: o.getAttribute('label') ?? undefined,
        value: o.querySelector('value')?.textContent ?? '',
    }));
    const media = Array.from(field.children)
        .filter((c) => c.localName === 'media' && c.namespaceURI === NS_MEDIA)
        .flatMap((m) => Array.from(m.querySelectorAll('uri')))
        .map((uri) => {
            const text = uri.textContent.trim();
            const data = text.startsWith('cid:') ? bob.get(text.slice('cid:'.length)) : undefined;
            return { type: uri.getAttribute('type') ?? undefined, uri: data ?? text };
        });
    return {
        var: field.getAttribute('var'),
        type: field.getAttribute('type') ?? 'text-single',
        required: !!field.querySelector(':scope > required'),
        ...(field.getAttribute('label') ? { label: field.getAttribute('label') } : {}),
        ...(field.querySelector(':scope > desc') ? { desc: field.querySelector(':scope > desc').textContent } : {}),
        ...(values.length === 1 ? { value: values[0] } : {}),
        ...(values.length > 1 ? { values } : {}),
        ...(options.length ? { options } : {}),
        ...(media.length ? { media } : {}),
    };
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
