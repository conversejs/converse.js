/**
 * Reading the errors that stanzas are answered with, for the errors they turn into.
 * @module @converse/daemon/stanza-errors
 */
import { errors, parsers } from '@converse/headless';

/** The conditions that say we may not do what we asked for. */
const NOT_PERMITTED = ['forbidden', 'not-allowed', 'not-authorized'];

/**
 * Whether it was refused because we lack the rights for it.
 * @param {import('@converse/headless').errors.StanzaError} error
 */
export function isRefusal(error) {
    return NOT_PERMITTED.includes(error.name);
}

/**
 * What the sender of an error said about it, as a sentence to add to a message, if it said anything.
 * @param {import('@converse/headless').errors.StanzaError} error
 */
export function saidIn(error) {
    return error.text ? ` It said: "${error.text}".` : '';
}

/**
 * The stanza error condition (RFC 6120 § 8.3.3) behind a failure, such as
 * "forbidden", for an RPCError's `data.condition`.
 * @param {unknown} e - What headless threw: a StanzaError or another error, the
 *  error stanza itself, or null for a request that wasn't answered in time
 * @returns {string|undefined} Undefined if no stanza error is behind it, or it names no condition
 */
export function conditionOf(e) {
    const error = e instanceof errors.StanzaError ? e.el : /** @type {any} */ (e)?.querySelector?.('error');
    return parsers.getErrorCondition(error);
}
