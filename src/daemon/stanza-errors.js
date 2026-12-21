/**
 * What a stanza error says, for the messages of the errors it turns into.
 * @module @converse/daemon/stanza-errors
 */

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
