/**
 * @copyright 2022, the Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 * @description Pure functions to help functionally parse messages.
 * @todo Other parsing helpers can be made more abstract and placed here.
 */
const helpers = {};

const escapeRegexChars = (string, char) => string.replace(RegExp('\\' + char, 'ig'), '\\' + char);

helpers.escapeCharacters = (characters) => (string) => characters.split('').reduce(escapeRegexChars, string);

// The backslash must come first: escaping it last would double the backslashes
// introduced by escaping the other metacharacters. "]" is a metacharacter too
// (a raw bracket is a syntax error under the "u" flag).
helpers.escapeRegexString = helpers.escapeCharacters('\\[^$.?*+(){}|]');

/**
 * Returns a function that looks up a text in the array. An exact match wins over
 * one that differs only in case.
 */
helpers.findFirstMatchInArray = (array) => (text) => {
    if (array.includes(text)) return text;

    // `for` is ~25% faster than using `Array.find()`
    for (let i = 0; i < array.length; i++) {
        if (text.localeCompare(array[i], undefined, { sensitivity: 'accent' }) === 0) {
            return array[i];
        }
    }
    return null;
};

const reduceReferences = ([text, refs], ref, index) => {
    let updated_text = text;
    let { begin, end } = ref;
    const { value } = ref;
    begin = begin - index;
    end = end - index - 1; // -1 to compensate for the removed @
    updated_text = `${updated_text.slice(0, begin)}${value}${updated_text.slice(end + 1)}`;
    return [updated_text, [...refs, { ...ref, begin, end }]];
};

helpers.reduceTextFromReferences = (text, refs) => refs.reduce(reduceReferences, [text, []]);

export default helpers;
