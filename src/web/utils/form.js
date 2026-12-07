import { api, converse, u } from '@converse/headless';

const { Strophe } = converse.env;

/**
 * @param {string} name
 * @param {string|string[]} value
 */
const tplXformField = (name, value) => `<field var="${name}">${value}</field>`;

/** @param {string} value */
const tplXformValue = (value) => `<value>${Strophe.xmlescape(value)}</value>`;

/**
 * @param {HTMLSelectElement} select
 * @return {string[]}
 */
export function getSelectValues(select) {
    const result = [];
    const options = select?.options;
    for (let i = 0, iLen = options.length; i < iLen; i++) {
        const opt = options[i];
        if (opt.selected) {
            result.push(opt.value || opt.text);
        }
    }
    return result;
}

/**
 * The value of an HTML form field, as a data form (XEP-0004) takes it: "1"
 * or "0" for a checkbox, and a list for a textarea (a line each) or a select.
 * @param {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} field
 * @return {string|string[]}
 */
export function getFieldValue(field) {
    if (field.getAttribute('type') === 'checkbox') {
        const { checked } = /** @type {HTMLInputElement} */ (field);
        return (checked && '1') || '0';
    } else if (field.tagName == 'TEXTAREA') {
        return field.value.split('\n').filter((s) => s.trim());
    } else if (field.tagName == 'SELECT') {
        return getSelectValues(/** @type {HTMLSelectElement} */ (field));
    }
    return field.value;
}

/**
 * Takes an HTML DOM and turns it into an XForm field.
 * @param {HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement} field - the field to convert
 * @return {Element}
 */
export function webForm2xForm(field) {
    const name = field.getAttribute('name');
    if (!name) {
        return null; // See #1924
    }
    const value = getFieldValue(field);
    return u.toStanza(tplXformField(name, Array.isArray(value) ? value.map(tplXformValue) : tplXformValue(value)));
}

/**
 * @param {HTMLTextAreaElement} textarea
 */
export function placeCaretAtEnd(textarea) {
    if (textarea !== document.activeElement) {
        textarea.focus();
    }
    // Double the length because Opera is inconsistent about whether a carriage return is one character or two.
    const len = textarea.value.length * 2;
    // Timeout seems to be required for Blink
    setTimeout(() => textarea.setSelectionRange(len, len), 1);
    // Scroll to the bottom, in case we're in a tall textarea
    // (Necessary for Firefox and Chrome)
    textarea.scrollTop = 999999;
}

/**
 * @param {string} s
 */
export function isMentionBoundary(s) {
    return s !== '@' && RegExp(`(\\p{Z}|\\p{P})`, 'u').test(s);
}

/**
 * Returns the current word being written in the input element
 * @method u#getCurrentWord
 * @param {HTMLInputElement|HTMLTextAreaElement} input - The HTMLElement in which text is being entered
 * @param {number} [index] - An optional rightmost boundary index. If given, the text
 *  value of the input element will only be considered up until this index.
 * @param {string|RegExp} [delineator] - An optional string delineator to
 *  differentiate between words.
 */
export function getCurrentWord(input, index, delineator) {
    if (!index) {
        index = input.selectionEnd || undefined;
    }
    let [word] = input.value.slice(0, index).split(/\s/).slice(-1);
    if (delineator) {
        [word] = word.split(delineator).slice(-1);
    }
    return word;
}

/**
 * @param {HTMLInputElement} input - The HTMLElement in which text is being entered
 * @param {string} new_value
 * @param {string} [suffix=' '] - String to append after the value
 */
export function replaceCurrentWord(input, new_value, suffix = ' ') {
    const caret = input.selectionEnd || undefined;
    const current_word = input.value.slice(0, caret).split(/\s/).pop();
    const value = input.value;
    const mention_boundary = isMentionBoundary(current_word[0]) ? current_word[0] : '';
    input.value =
        value.slice(0, caret - current_word.length) + mention_boundary + `${new_value}${suffix}` + value.slice(caret);
    const selection_end = caret - current_word.length + new_value.length + suffix.length;
    input.selectionEnd = mention_boundary ? selection_end + mention_boundary.length : selection_end;
}

/**
 * Validates a JID for user input scenarios where locked_domain or default_domain
 * may be configured. When these settings are present, users can enter just a username
 * without the domain part.
 * @param {string} jid - The JID to validate
 * @returns {boolean} True if the JID is valid or if a domain will be auto-appended
 */
export function isValidJIDInput(jid) {
    if (!jid) {
        return false;
    }

    const has_implicit_domain = api.settings.get('locked_domain') || api.settings.get('default_domain');
    if (has_implicit_domain) {
        // Domain will be appended automatically, so any non-empty input is valid
        return true;
    }

    // Without implicit domain, require a full valid JID
    return u.isValidJID(jid);
}
