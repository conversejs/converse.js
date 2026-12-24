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
import { getErrorCondition, parseXForm } from '../../shared/parsers.js';

const { Strophe, stx, u } = converse.env;

const NS_PARS = 'urn:xmpp:pars:0';
const NS_IBR_TOKEN = 'urn:xmpp:ibr-token:0';
const NS_CAPTCHA = 'urn:xmpp:captcha';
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
 * @property {{ var: string, value: string }[]} hidden - A data form's hidden fields, FORM_TYPE
 *  included, sent back as they came
 * @property {string} [token] - The invite token the server accepted on this stream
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
        const { invites } = await openStream(conn, domain, timeout, () => forget(conn));
        if (token) await presentToken(conn, domain, token, timeout);
        const { form, kind, hidden } = await getForm(conn, domain, timeout);
        sessions.set(form.id, { conn, domain, timeout, kind, hidden, token });
        return { ...form, invites };
    } catch (e) {
        conn.disconnect();
        throw e;
    }
}

/**
 * Forgets the form whose stream ended, so that submitting it fails as
 * `closed` at once rather than timing out.
 * @param {StropheConnection} conn
 */
function forget(conn) {
    for (const [id, session] of sessions) {
        if (session.conn === conn) sessions.delete(id);
    }
}

/**
 * Submits a fetched form with the values given, by field name. A data
 * form's hidden fields are sent back as they came. Once the account is
 * registered, the stream is closed. If the server refuses, it stays open, so
 * that the form can be submitted again with other values.
 *
 * An invite token is presented first, unless the server accepted it on this
 * stream already.
 * @param {string} id - The form's id
 * @param {Record<string, string|string[]>} values - A list for a field that takes several values
 * @param {import('./types').RegistrationSubmitOptions} [options]
 * @returns {Promise<import('./types').RegistrationResult>}
 */
export async function submitForm(id, values, { token } = {}) {
    const session = sessions.get(id);
    if (!session) {
        throw new RegistrationError('closed', 'The registration form was closed, or its connection ended');
    }
    const { conn, domain, timeout, kind, hidden } = session;
    if (!values.username) throw new TypeError('A username is needed to register an account');

    const fields = Object.entries(values).filter(([name]) => name !== 'FORM_TYPE');
    const iq =
        kind === 'xform'
            ? stx`
                <iq type="set" id="${u.getUniqueId()}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        <x xmlns="${Strophe.NS.XFORM}" type="submit">
                            ${
                                hidden.some((f) => f.var === 'FORM_TYPE')
                                    ? ''
                                    : stx`<field var="FORM_TYPE"><value>${Strophe.NS.REGISTER}</value></field>`
                            }
                            ${hidden
                                .filter((f) => !Object.hasOwn(values, f.var))
                                .map((f) => stx`<field var="${f.var}"><value>${f.value}</value></field>`)}
                            ${fields.map(
                                ([name, value]) =>
                                    stx`<field var="${name}">${[value].flat().map((v) => stx`<value>${v}</value>`)}</field>`,
                            )}
                        </x>
                    </query>
                </iq>`.tree()
            : stx`
                <iq type="set" id="${u.getUniqueId()}" xmlns="jabber:client">
                    <query xmlns="${Strophe.NS.REGISTER}">
                        ${fields.map(([name, value]) => stx`<${name}>${[value].flat().join(' ')}</${name}>`)}
                    </query>
                </iq>`.tree();
    let result;
    try {
        if (token && token !== session.token) {
            await presentToken(conn, domain, token, timeout);
            session.token = token;
        }
        result = await sendIQ(conn, iq, timeout);
    } catch (e) {
        // A refused token leaves the stream as it was, for another try.
        if (!(e instanceof RegistrationError && e.condition === 'invalid-token')) closeForm(id);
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
 * @param {() => void} onEnded - Called when the stream ends after it opened
 * @returns {Promise<{ invites: boolean }>} Whether the server's stream features say that it takes
 *  invite tokens (XEP-0445)
 */
function openStream(conn, domain, timeout, onEnded) {
    let opened = false;
    let invites = false;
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
        // Strophe keeps the features only once authenticated.
        conn.xmlInput = (el) => {
            invites ||= Array.from(/** @type {Element} */ (el).getElementsByTagName('register')).some(
                (r) => r.namespaceURI === NS_IBR_TOKEN,
            );
        };
        const connect_cb = conn._connect_cb.bind(conn);
        conn._connect_cb = (req, callback, raw) => {
            connect_cb(req, callback, raw);
            if (conn.connected && !conn.disconnecting && !opened) {
                opened = true;
                clearTimeout(timer);
                // The features are in. What follows isn't always an element.
                conn.xmlInput = Strophe.Connection.prototype.xmlInput;
                resolve({ invites });
            }
        };
        conn.connect(domain, '', (status, condition) => {
            if (opened) {
                if (status === Strophe.Status.DISCONNECTED) onEnded();
            } else if (status === Strophe.Status.CONNFAIL) {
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
    const condition = getErrorCondition(error);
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
            { text },
        );
    }
}

/**
 * Asks the server which fields a registration takes.
 * @param {StropheConnection} conn
 * @param {string} domain
 * @param {number} timeout
 * @returns {Promise<{ form: Omit<import('./types').RegistrationForm, 'invites'>, kind: Session['kind'], hidden: Session['hidden'] }>}
 */
async function getForm(conn, domain, timeout) {
    const iq = stx`
        <iq type="get" id="${u.getUniqueId()}" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.REGISTER}"/>
        </iq>`.tree();
    const result = await sendIQ(conn, iq, timeout);
    if (result.getAttribute('type') === 'error') throw refusal(parseError(result));

    // Not an [xmlns] selector: that matches nothing on a browser's namespaced XML.
    const query = Array.from(result.children).find(
        (el) => el.localName === 'query' && el.namespaceURI === Strophe.NS.REGISTER,
    );
    if (!query) throw new RegistrationError('unsupported', "The server doesn't support in-band registration");

    const children = Array.from(query.children);
    // Only web pages: a server's URL ends up as a link the user may follow.
    const urls = children
        .filter((el) => el.localName === 'x' && el.namespaceURI === NS_OOB)
        .flatMap((x) => Array.from(x.querySelectorAll('url')).map((url) => url.textContent.trim()))
        .filter((url) => /^https?:\/\//i.test(url));
    const base = { id: u.getUniqueId(), domain, urls };

    const xform = children.some((el) => el.localName === 'x' && el.namespaceURI === Strophe.NS.XFORM)
        ? parseXForm(query)
        : null;
    if (xform) {
        const hidden = xform.fields
            .filter((f) => f.type === 'hidden')
            .map((f) => ({ var: f.var, value: f.value ?? '' }));
        const value_of = (name) => hidden.find((f) => f.var === name)?.value;
        return {
            kind: 'xform',
            hidden,
            form: {
                ...base,
                title: xform.title ?? undefined,
                instructions: xform.instructions ?? undefined,
                captcha:
                    value_of('FORM_TYPE') === NS_CAPTCHA ||
                    value_of('challenge') !== undefined ||
                    xform.fields.some((f) => f.uri),
                fields: xform.fields.filter((f) => f.type !== 'hidden'),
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
            fields: listed.map((el) => legacyField(el.localName, el.textContent)),
        },
    };
}

/**
 * A legacy form's field, in the shape {@link parseXForm} gives a data form's.
 * It has no label or type, only a name.
 * @param {string} name
 * @param {string} [value]
 * @returns {import('../../shared/types').XFormField}
 */
function legacyField(name, value) {
    return {
        var: name,
        label: name,
        type: /** @type {import('../../shared/types').XFormField['type']} */ (
            name === 'password' ? 'password' : name === 'email' ? 'email' : 'text'
        ),
        required: true,
        readonly: false,
        ...(value ? { value } : {}),
    };
}

/**
 * The error for a server's refusal of a registration.
 * @param {{ condition: string|undefined, text: string|undefined }} error
 */
function refusal({ condition, text }) {
    switch (condition) {
        case 'conflict':
            return new RegistrationError('conflict', withText('The account exists already', text), { text });
        case 'not-acceptable':
        case 'bad-request':
        case 'jid-malformed':
            return new RegistrationError(
                'not-acceptable',
                withText("The server didn't accept the username or password", text),
                { text },
            );
        case 'not-allowed':
        case 'forbidden':
        case 'not-authorized':
        case 'registration-required':
            return new RegistrationError('not-allowed', withText("The server doesn't allow this registration", text), {
                text,
            });
        case 'resource-constraint':
        case 'policy-violation':
            return new RegistrationError(
                'rate-limited',
                withText('The server allows no more registrations from here for now', text),
                { text },
            );
        case 'service-unavailable':
        case 'feature-not-implemented':
            return new RegistrationError(
                'unsupported',
                withText("The server doesn't support in-band registration", text),
                { text },
            );
        default:
            return new RegistrationError(
                'failed',
                withText(`The registration failed (${condition ?? 'no reason given'})`, text),
                { text },
            );
    }
}
