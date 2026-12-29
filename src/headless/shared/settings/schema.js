import log from '@converse/log';
import { anyOf, coerce } from './schema-helpers.js';
import { validate } from './validate.js';

const stripTrailingSlashes = (v) => (typeof v === 'string' ? v.replace(/\/+$/, '') : v);

/**
 * Registry of per-setting schemas, keyed by setting name. Values are Standard
 * Schema (v1) compliant. Normalizing at the point settings are *written* (rather
 * than read) means every consumer — and every future consumer — sees an
 * already-normalized value.
 * @type {Map<string, import('./types').StandardSchemaV1>}
 */
const SETTING_SCHEMAS = new Map([['assets_path', coerce(stripTrailingSlashes)]]);

/**
 * Register the schemas of settings, replacing any registered earlier.
 * @param {Record<string, import('./types').StandardSchemaV1>} schemas
 */
export function registerSchemas(schemas) {
    Object.entries(schemas).forEach(([key, schema]) => SETTING_SCHEMAS.set(key, schema));
}

/**
 * Let settings also take the values that the given schemas accept, on top of
 * what the schemas already registered for them do.
 * @param {Record<string, import('./types').StandardSchemaV1>} schemas
 */
export function widenSchemas(schemas) {
    for (const [key, schema] of Object.entries(schemas)) {
        const registered = SETTING_SCHEMAS.get(key);
        if (registered) {
            SETTING_SCHEMAS.set(key, anyOf([registered, schema]));
        } else {
            log.error(`Can't widen setting "${key}", no schema is registered for it (yet).`);
        }
    }
}

/**
 * Check a value that didn't come from the integrator, without logging anything.
 * A setting without a schema can't be checked, so any value for it is rejected.
 * @param {string} key
 * @param {unknown} value
 * @returns {import('./types').StandardResult}
 */
export function validateSetting(key, value) {
    const schema = SETTING_SCHEMAS.get(key);
    return schema ? validate(schema, value) : { issues: [{ message: 'no schema is registered for this setting' }] };
}

/**
 * Pass values set by the integrator or a plugin through their registered
 * schemas. Those without a schema are left as they are.
 * @param {Record<string, any>} attrs
 * @returns {{ values: Record<string, any>, errors: Record<string, string> }}
 *  A copy of `attrs`, with invalid values unchanged, and an error for each of those.
 */
export function normalizeSettings(attrs) {
    const values = { ...attrs };
    const errors = {};
    for (const key of Object.keys(values)) {
        const schema = SETTING_SCHEMAS.get(key);
        if (!schema) continue;

        const { value, issues } = validate(schema, values[key], { libraryOptions: { from_integrator: true } });
        if (issues?.length) {
            errors[key] = `Invalid value for setting "${key}": ${issues.map((i) => i.message).join(', ')}`;
        } else {
            values[key] = value;
        }
    }
    return { values, errors };
}
