import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import { CodedError } from '../../shared/errors.js';

const { Strophe } = converse.env;

/** What a JID's local part may hold (RFC 7622, 3.3.1). */
const LOCALPART = /^[^\s"&'/:<>@]+$/;

/**
 * Runs the server's command to create an account invite. A server may give the
 * invite at once, or a form to fill in first.
 * @param {string} domain
 * @param {string} [username]
 * @returns {Promise<import('./types').Invite>}
 */
export async function requestInvite(domain, username) {
    if (username !== undefined && (typeof username !== 'string' || !LOCALPART.test(username))) {
        throw new CodedError(
            'invalid-username',
            `A username is the part of a JID before the "@", such as "juliet", not ${JSON.stringify(username)}`,
        );
    }

    const node = `${Strophe.NS.INVITE}#create-account`;
    let result = await api.adhoc.fetchCommandForm(domain, node);
    if (result.type === 'form') {
        const { sessionid, actions } = result;
        const action = !actions.length || actions.includes('complete') ? 'complete' : 'execute';
        result = await api.adhoc.runCommand(domain, sessionid, node, action, fillIn(domain, result.fields, username));
        if (result.error) throw result.error;
    }

    const invite = parseInvite(result.fields);
    if (!invite) {
        const said = result.note?.text;
        throw new CodedError('no-invite', `${domain} didn't give an invite${said ? `: ${said}` : ''}`);
    }
    return invite;
}

/**
 * The form's answers: the username, and the values the server filled in itself.
 * @param {string} domain
 * @param {import('../../shared/types').XFormField[]} [fields]
 * @param {string} [username]
 * @returns {{ name: string, value: string|string[] }[]}
 */
function fillIn(domain, fields = [], username) {
    /** @type {Map<string, string|string[]>} */
    const values = new Map();
    for (const { var: name, type, value, values: list, checked } of fields) {
        if (!name || type === 'fixed') continue;
        const given = checked ? '1' : (list ?? value);
        if (given?.length) values.set(name, given);
    }
    if (username) values.set('username', username);

    const missing = fields.filter((f) => f.required && !values.has(f.var)).map((f) => f.var);
    if (missing.length) {
        throw new CodedError('fields-required', `${domain} needs more to create an invite: ${missing.join(', ')}`);
    }
    return Array.from(values, ([name, value]) => ({ name, value }));
}

/**
 * @param {import('../../shared/types').XFormField[]} [fields]
 * @returns {import('./types').Invite|null} Null if there's no URI with a token
 */
function parseInvite(fields = []) {
    const get = (name) => fields.find((f) => f.var === name)?.value || null;
    const uri = get('uri');
    const [, address, query] = uri?.match(/^xmpp:([^?]*)\?(.*)$/) ?? [];
    const token = query?.match(/(?:^|;)preauth=([^;]+)/)?.[1];
    if (!token) return null;

    return {
        uri,
        token: decode(token),
        jid: address.includes('@') ? decode(address) : null,
        landing_url: get('landing-url'),
        // XEP-0401 names this field "expire" in its text, and "expiry" in its registry entry.
        expires: get('expire') ?? get('expiry'),
    };
}

/**
 * Decodes a part of a URI, or returns it as it is if it isn't encoded properly.
 * @param {string} text
 */
function decode(text) {
    try {
        return decodeURIComponent(text);
    } catch {
        return text;
    }
}
