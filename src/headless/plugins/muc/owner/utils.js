/**
 * A groupchat's configuration, as its owner sees it: the owner form (XEP-0045
 * § 10.2), which the server sends with each field's type, current value and,
 * for a list, the values it takes. Settings asked for are checked against
 * that form before anything is sent, so a setting the server doesn't have,
 * or a value it doesn't take, is refused rather than silently dropped: a
 * groupchat meant to be members-only mustn't end up open because the server
 * names the field differently.
 *
 * Settings are named as the fields are, without the "muc#roomconfig_" prefix
 * ("membersonly", "whois"). A field outside that namespace keeps its full name.
 *
 * The form is parsed here rather than with `parsers.parseXForm`, which is
 * made for showing a form, and gives some fields the type of the input that
 * shows them instead of their XEP-0004 type.
 */
import converse from '../../../shared/api/public.js';
import { CodedError } from '../../../shared/errors.js';
import { sendRoomIQ } from '../utils.js';

const { Strophe, stx, sizzle } = converse.env;

const PREFIX = 'muc#roomconfig_';

/**
 * Thrown instead of configuring a groupchat when settings asked for aren't
 * among its form's fields, or have values those fields don't take. Nothing
 * is sent then.
 */
export class RoomSettingsError extends CodedError {
    /**
     * @param {string[]} problems - What's wrong with each setting that won't do
     * @param {string[]} settings - The names of the groupchat's settings
     */
    constructor(problems, settings) {
        super('invalid-room-settings', problems.join('; '));
        this.name = 'RoomSettingsError';
        this.problems = problems;
        this.settings = settings;
    }
}

/**
 * @param {Element} el
 * @param {string} name
 * @returns {Element[]}
 */
const children = (el, name) => Array.from(el.children).filter((child) => child.localName === name);

/**
 * The fields of an owner form, as the server sent them.
 * @param {Element} stanza - The IQ result holding the form
 * @returns {import('../types').RoomConfigField[]}
 */
export function parseConfigForm(stanza) {
    const form = sizzle(`query[xmlns="${Strophe.NS.MUC_OWNER}"] > x[xmlns="${Strophe.NS.XFORM}"]`, stanza).pop();
    if (!form) return [];
    return children(form, 'field')
        .filter((field) => field.getAttribute('var'))
        .map((field) => {
            const type = field.getAttribute('type') || 'text-single';
            const options = children(field, 'option').flatMap((o) =>
                children(o, 'value').map((v) => v.textContent ?? ''),
            );
            return {
                var: field.getAttribute('var'),
                name: field.getAttribute('var').replace(PREFIX, ''),
                type,
                label: field.getAttribute('label'),
                values: children(field, 'value').map((v) => v.textContent ?? ''),
                options: type.startsWith('list-') ? options : null,
            };
        });
}

/**
 * A field's value as a setting: a boolean for a yes/no field, an array for
 * one that takes several values, else a string, or null if it's unset. A
 * password is never given, only whether there is one, as "(hidden)".
 * @param {import('../types').RoomConfigField} field
 * @param {string[]} [values]
 * @returns {import('../types').RoomSetting}
 */
export function settingValue(field, values = field.values) {
    if (field.type === 'text-private') return values.some(Boolean) ? '(hidden)' : null;
    if (field.type === 'boolean') return values[0] === '1' || values[0] === 'true';
    if (field.type.endsWith('-multi')) return [...values];
    return values[0] ?? null;
}

/**
 * Fields that only describe the form, and can't be set.
 * @param {import('../types').RoomConfigField} field
 */
export const isSettable = (field) => field.type !== 'fixed' && field.type !== 'hidden';

/**
 * A groupchat's settings by name, as {@link settingValue} gives them, but for its password.
 * @param {import('../types').RoomConfigField[]} fields
 * @returns {Record<string, import('../types').RoomSetting>}
 */
export function settingsOf(fields) {
    // A password is left out, so that settings read from one groupchat can be given to another as they are.
    const shown = fields.filter((f) => isSettable(f) && f.type !== 'text-private');
    return Object.fromEntries(shown.map((f) => [f.name, settingValue(f)]));
}

/**
 * The values a setting gives a field, as the form sends them, or why it can't.
 * @param {import('../types').RoomConfigField} field
 * @param {unknown} value - A boolean, number, string or list, or null for no value.
 *  A string for a field that takes several values is split, a text field's by
 *  lines, any other's by commas, as for a value typed on a command line.
 * @returns {string[]|string} The values, or what's wrong
 */
function valuesFor(field, value) {
    const { type, options } = field;
    const scalar = typeof value === 'string' || typeof value === 'number';

    if (type === 'boolean') {
        if (value === true || value === 1 || value === '1' || value === 'true') return ['1'];
        if (value === false || value === 0 || value === '0' || value === 'false') return ['0'];
        return 'must be true or false';
    }
    // Unset, as the settings of a groupchat give a field with no value.
    if (value === null) return [];

    let values;
    if (type.endsWith('-multi')) {
        if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) {
            values = value.map(String);
        } else if (typeof value === 'string') {
            const separator = type === 'text-multi' ? /\n/ : /\s*,\s*/;
            values = value === '' ? [] : value.split(separator);
        } else {
            return 'must be a list of values';
        }
    } else if (scalar) {
        values = [String(value)];
    } else {
        return 'must be a single value';
    }
    if (options?.length) {
        const wrong = values.filter((v) => !options.includes(v));
        if (wrong.length) return `takes ${options.map((o) => `"${o}"`).join(', ')}, not "${wrong.join('", "')}"`;
    }
    return values;
}

/**
 * @param {import('../types').RoomConfigField} field
 * @param {string[]} values
 */
function hasValues(field, values) {
    const normalized = (/** @type {string[]} */ list) =>
        field.type === 'boolean' ? list.map((v) => (v === 'true' ? '1' : v === 'false' ? '0' : v)) : [...list].sort();
    const [a, b] = [normalized(values), normalized(field.values)];
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Fills in the form with the settings asked for, and says what that changes.
 * Every setting is checked first, and all that won't do are refused together.
 * @param {import('../types').RoomConfigField[]} fields - The form, with the groupchat's current values
 * @param {Record<string, unknown>} settings - By name, with or without the prefix
 * @returns {{ fields: import('../types').RoomConfigField[], changes: import('../types').RoomSettingChange[] }}
 *  Every field, with its new value where a setting gives it one, and what changed
 * @throws {RoomSettingsError}
 */
export function fillForm(fields, settings) {
    const problems = [];
    const wanted = new Map();
    for (const [name, value] of Object.entries(settings)) {
        const field = fields.find((f) => f.var === name || f.var === `${PREFIX}${name}`);
        if (!field) {
            problems.push(`"${name}" isn't one of this groupchat's settings`);
        } else if (!isSettable(field)) {
            problems.push(`"${name}" can't be set`);
        } else {
            const values = valuesFor(field, value);
            if (typeof values === 'string') problems.push(`"${name}" ${values}`);
            else wanted.set(field.var, values);
        }
    }
    if (problems.length) {
        throw new RoomSettingsError(
            problems,
            fields.filter(isSettable).map((f) => f.name),
        );
    }
    const changes = [];
    const filled = fields.map((field) => {
        const values = wanted.get(field.var);
        if (!values || hasValues(field, values)) return field;
        changes.push({ name: field.name, from: settingValue(field), to: settingValue(field, values) });
        return { ...field, values };
    });
    return { fields: filled, changes };
}

/**
 * Asks a groupchat for its owner form, with its current settings.
 * @param {string} jid
 * @returns {Promise<import('../types').RoomConfigField[]>}
 */
export async function fetchConfigForm(jid) {
    const result = await sendRoomIQ(
        stx`<iq to="${jid}" type="get" xmlns="jabber:client"><query xmlns="${Strophe.NS.MUC_OWNER}"/></iq>`,
    );
    return parseConfigForm(result);
}

/**
 * Submits the owner form, with every field the form has, as XEP-0045 has it.
 * @param {string} jid
 * @param {import('../types').RoomConfigField[]} fields
 */
export function submitConfigForm(jid, fields) {
    return sendRoomIQ(
        stx`<iq to="${jid}" type="set" xmlns="jabber:client">
            <query xmlns="${Strophe.NS.MUC_OWNER}">
                <x xmlns="${Strophe.NS.XFORM}" type="submit">
                    ${fields
                        .filter((f) => f.type !== 'fixed')
                        .map(
                            (f) => stx`<field var="${f.var}">${f.values.map((v) => stx`<value>${v}</value>`)}</field>`,
                        )}
                </x>
            </query>
        </iq>`,
    );
}
