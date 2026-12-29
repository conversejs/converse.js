import isEqual from 'lodash-es/isEqual.js';
import pick from 'lodash-es/pick.js';
import { EventEmitter } from '@converse/skeletor';
import log from '@converse/log';
import { DEFAULT_SETTINGS, REMOVED_SETTINGS } from './constants.js';
import { normalizeSettings, registerSchemas, widenSchemas } from './schema.js';
import { merge } from '../../utils/object.js';

let app_settings;
let init_settings = {}; // Container for settings passed in via converse.initialize

/**
 * Settings whose user-provided value is *deep-merged* onto the default (and onto
 * the current value, for `api.settings.set`) instead of replacing it wholesale.
 * Opt in per setting via the `deep_merge` option of `api.settings.extend`.
 *
 * Only suitable for plain-object settings: array, function, RegExp or DOM-node
 * values can't be structured-cloned/merged and fall back to replace semantics.
 * @type {Set<string>}
 */
const deep_merge_settings = new Set();

/** @param {unknown} o */
function isPlainObject(o) {
    return o !== null && typeof o === 'object' && !Array.isArray(o);
}

/**
 * Deep-merge `override` onto a *clone* of `base`, returning a new object so the
 * default (or current) value is never mutated. Falls back to returning
 * `override` when either side isn't a plain object, preserving replace semantics.
 * @param {*} base
 * @param {*} override
 * @returns {*}
 */
function deepMergeSetting(base, override) {
    if (!isPlainObject(base) || !isPlainObject(override)) return override;
    const merged = structuredClone(base);
    merge(merged, override);
    return merged;
}

/**
 * Settings found to have an invalid value while Converse starts. A plugin that
 * loads later might still widen what they accept, so {@link checkAppSettings}
 * has the final say, once all plugins are initialized.
 * @type {Set<string>}
 */
const invalid_settings = new Set();
let is_starting = false;

/** @param {Record<string, string>} errors */
function throwIfInvalid(errors) {
    const messages = Object.values(errors);
    if (messages.length) throw new Error(`Config Error: ${messages.join('\n')}`);
}

class AppSettings extends EventEmitter(Object) {}

export function getAppSettings() {
    return app_settings;
}

export function initAppSettings(settings) {
    init_settings = settings;

    for (const [name, replacement] of Object.entries(REMOVED_SETTINGS)) {
        if (settings?.[name] !== undefined) log.warn(`The ${name} setting has been removed. ${replacement}`);
    }

    app_settings = new AppSettings();
    is_starting = true;
    invalid_settings.clear();

    // Allow only whitelisted settings to be overwritten via converse.initialize
    const allowed_settings = pick(settings, Object.keys(DEFAULT_SETTINGS));
    for (const [k, v] of Object.entries(allowed_settings)) {
        // Deep-merge keys keep the default's unspecified sub-keys; the rest replace.
        if (deep_merge_settings.has(k)) allowed_settings[k] = deepMergeSetting(DEFAULT_SETTINGS[k], v);
    }
    const { values, errors } = normalizeSettings(allowed_settings);
    Object.keys(errors).forEach((k) => invalid_settings.add(k));
    Object.assign(app_settings, DEFAULT_SETTINGS, values);
}

/**
 * To be called once all plugins are initialized. Refusing to start is safer than
 * running with a setting that doesn't do what the integrator meant, for example
 * one that limits what others learn about the user.
 * @throws {Error} If settings have an invalid value, naming all of them.
 */
export function checkAppSettings() {
    is_starting = false;
    const { values, errors } = normalizeSettings(pick(app_settings, [...invalid_settings]));
    throwIfInvalid(errors);
    Object.assign(app_settings, values);
    invalid_settings.clear();
}

export function getInitSettings() {
    return init_settings;
}

export function getAppSetting(key) {
    if (app_settings && Object.keys(DEFAULT_SETTINGS).includes(key)) {
        return app_settings[key];
    }
}

/**
 * @param {Record<string, any>} settings - New settings (or new defaults for existing settings).
 * @param {import('./types').ExtendSettingsOptions} [options] - Settings listed in
 *  `deep_merge` must be plain objects (see {@link deepMergeSetting}).
 * @throws {Error} If a value is invalid, which leaves that setting as it was. While
 *  Converse is starting this doesn't throw, but is left to {@link checkAppSettings}.
 */
export function extendAppSettings(settings, options = {}) {
    options.deep_merge?.forEach((k) => deep_merge_settings.add(k));
    // These come first, since the values are normalized below.
    if (options.schemas) registerSchemas(options.schemas);
    if (options.widen) widenSchemas(options.widen);

    merge(DEFAULT_SETTINGS, settings);
    // When updating the settings, we need to avoid overwriting the
    // initialization_settings (i.e. the settings passed in via converse.initialize).
    const allowed_keys = Object.keys(settings).filter((k) => k in DEFAULT_SETTINGS);
    const allowed_site_settings = pick(init_settings, allowed_keys);
    const combined = {};
    for (const k of allowed_keys) {
        if (!(k in allowed_site_settings)) {
            combined[k] = settings[k]; // No site override: use the (new) default.
        } else if (deep_merge_settings.has(k)) {
            // Deep-merge the site override onto the default so unspecified
            // sub-keys keep their default value instead of being dropped.
            combined[k] = deepMergeSetting(DEFAULT_SETTINGS[k], allowed_site_settings[k]);
        } else {
            combined[k] = allowed_site_settings[k]; // Site override replaces the default.
        }
    }
    // A schema can also be for a setting that was already registered. One that's
    // undefined because nobody set it has no value to check.
    const existing_keys = Object.keys(options.schemas ?? {}).filter(
        (k) => k in DEFAULT_SETTINGS && !(k in combined) && (k in init_settings || app_settings[k] !== undefined),
    );
    Object.assign(combined, pick(app_settings, existing_keys));

    const { values, errors } = normalizeSettings(combined);
    if (is_starting) {
        Object.keys(values).forEach((k) => (k in errors ? invalid_settings.add(k) : invalid_settings.delete(k)));
    } else {
        Object.keys(errors).forEach((k) => delete values[k]);
    }
    // Replaced instead of merged, as the current value can be the default itself.
    const existing_values = pick(values, existing_keys);
    existing_keys.forEach((k) => delete values[k]);
    merge(app_settings, values);
    Object.assign(app_settings, existing_values);
    if (!is_starting) throwIfInvalid(errors);
}

/**
 * @param {string} name
 * @param {Function} func
 * @param {any} context
 */
export function registerListener(name, func, context) {
    app_settings.on(name, func, context);
}

/**
 * @param {string} name
 * @param {Function} func
 */
export function unregisterListener(name, func) {
    app_settings.off(name, func);
}

/**
 * @param {Object|string} key An object containing config settings or alternatively a string key
 * @param {string} [val] The value, if the previous parameter is a key
 * @throws {Error} If a value is invalid, in which case nothing is changed.
 */
export function updateAppSettings(key, val) {
    if (key == null) return; // eslint-disable-line no-eq-null

    let attrs = {};
    if (key instanceof Object) {
        attrs = key;
    } else if (typeof key === 'string') {
        attrs[key] = val;
    }

    const new_settings = {};
    for (const k of Object.keys(attrs).filter((k) => k in DEFAULT_SETTINGS)) {
        // Deep-merge settings patch their current value; everything else replaces it.
        new_settings[k] = deep_merge_settings.has(k) ? deepMergeSetting(app_settings[k], attrs[k]) : attrs[k];
    }
    const { values, errors } = normalizeSettings(new_settings);
    throwIfInvalid(errors);

    const changed = {};
    Object.entries(values).forEach(([k, new_val]) => {
        invalid_settings.delete(k);
        if (!isEqual(app_settings[k], new_val)) {
            changed[k] = new_val;
            app_settings[k] = new_val;
        }
    });
    Object.keys(changed).forEach((k) => app_settings.trigger('change:' + k, changed[k]));
    app_settings.trigger('change', changed);
}
