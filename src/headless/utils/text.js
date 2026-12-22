import p from './parse-helpers.js';

/**
 * @param {string} text
 * @returns {string}
 */
export function firstCharToUpperCase(text) {
    if (!text) {
        return '';
    }

    if ('\uD83D\uDE00'.length === 1) {
        return text.charAt(0).toLocaleUpperCase() + text.substring(1);
    }

    const firstChar = text.codePointAt(0);
    const index = firstChar > 0xffff ? 2 : 1;

    return String.fromCodePoint(firstChar).toLocaleUpperCase() + text.substring(index);
}

/**
 * @param {string} string
 * @param {string[]} candidates
 * @returns {string}
 */
export function getLongestSubstring(string, candidates) {
    /**
     * @param {string} accumulator
     * @param {string} current_value
     * @returns {string}
     */
    function reducer(accumulator, current_value) {
        if (string.startsWith(current_value)) {
            if (current_value.length > accumulator.length) {
                return current_value;
            } else {
                return accumulator;
            }
        } else {
            return accumulator;
        }
    }
    return candidates.reduce(reducer, '');
}

/**
 * @param {any} s
 * @returns {boolean}
 */
export function isString(s) {
    return typeof s === 'string' || s instanceof String;
}

/**
 * Whether the text contains the name as a separate word, in any script. The name
 * itself may contain, start or end with characters that aren't word characters.
 * @param {string|null} [text]
 * @param {string|null} [name]
 * @param {{ ignore_case?: boolean }} [options]
 * @returns {boolean}
 */
export function containsName(text, name, { ignore_case = false } = {}) {
    if (!text || !name) return false;

    const word_char = '[\\p{L}\\p{M}\\p{N}_]';
    const regex = `(?<!${word_char})${p.escapeRegexString(name)}(?!${word_char})`;
    return new RegExp(regex, ignore_case ? 'iu' : 'u').test(text);
}
