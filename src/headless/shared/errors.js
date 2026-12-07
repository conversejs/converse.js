export class MethodNotImplementedError extends Error {}

/**
 * An error with a stable `code`. Clients map the code to their own text, so the
 * message is a developer aid only and nothing shows it to users.
 */
export class CodedError extends Error {
    /**
     * @param {string} code
     * @param {string} message
     */
    constructor(code, message) {
        super(message);
        this.name = 'CodedError';
        this.code = code;
    }
}

/**
 * Raised when creating an account with in-band registration (XEP-0077)
 * fails. `condition` says why.
 */
export class RegistrationError extends Error {
    name = 'RegistrationError';

    /**
     * @param {import('./types').RegistrationCondition} condition
     * @param {string} message
     * @param {{ fields?: string[], text?: string, cause?: unknown }} [options] - `fields` names
     *  those the server asked for that weren't filled in, for `fields-required`. `text` is what the
     *  server said, in its own words, if anything.
     */
    constructor(condition, message, { fields, text, ...options } = {}) {
        super(message, options);
        this.condition = condition;
        if (fields) this.fields = fields;
        if (text) this.text = text;
    }
}

export class IQError extends Error {
    /**
     * @param {string} message
     * @param {Element} iq
     */
    constructor(message, iq) {
        super(message);
        this.name = 'IQError';
        this.iq = iq;
    }
}

/**
 * Custom error for indicating timeouts
 * @namespace converse.env
 */
export class TimeoutError extends Error {
    /**
     * @param  {string} message
     */
    constructor(message) {
        super(message);
        this.retry_event_id = null;
    }
}

export class StanzaError extends Error {
    /**
     * @typedef {import("./types").ErrorName} ErrorName
     * @typedef {import("./types").ErrorType} ErrorType
     * @typedef {import("./types").ErrorExtra} ErrorExtra
     */

    /**
     * @param {ErrorName|'unknown'} name
     * @param {Element} e - The <error> element from a stanza
     * @param {Record<string, any>} [extra] - Extra properties from plugin parsers
     */
    constructor(name, e, extra) {
        super(name);
        /** @type {ErrorName|'unknown'} */
        this.name = name;
        /** @type {string} */
        this.message = name;
        /**
         * What the sender said about the error, in its own words, if anything.
         * @type {string|null}
         */
        this.text = e.querySelector('text')?.textContent ?? null;
        /** @type {ErrorType} */
        this.type = /** @type {ErrorType} */ (e.getAttribute('type'));
        /** @type {Element} */
        this.el = e;
        /** @type {ErrorExtra} */
        this.extra = extra;
    }
}

export class StanzaParseError extends Error {
    /**
     * @param {Element} stanza
     * @param {string} [message]
     */
    constructor(stanza, message) {
        super(message);
        this.name = 'StanzaParseError';
        this.stanza = stanza;
    }
}

export class BadRequestError extends StanzaError {}
export class ConflictError extends StanzaError {}
export class FeatureNotImplementedError extends StanzaError {}
export class ForbiddenError extends StanzaError {}
export class GoneError extends StanzaError {}
export class InternalServerError extends StanzaError {}
export class ItemNotFoundError extends StanzaError {}
export class JIDMalformedError extends StanzaError {}
export class NotAcceptableError extends StanzaError {}
export class NotAllowedError extends StanzaError {}
export class NotAuthorizedError extends StanzaError {}
export class PaymentRequiredError extends StanzaError {}
export class RecipientUnavailableError extends StanzaError {}
export class RedirectError extends StanzaError {}
export class RegistrationRequiredError extends StanzaError {}
export class RemoteServerNotFoundError extends StanzaError {}
export class RemoteServerTimeoutError extends StanzaError {}
export class ResourceConstraintError extends StanzaError {}
export class ServiceUnavailableError extends StanzaError {}
export class SubscriptionRequiredError extends StanzaError {}
export class UndefinedConditionError extends StanzaError {}
export class UnexpectedRequestError extends StanzaError {}
