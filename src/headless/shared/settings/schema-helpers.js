import { reject, validate } from './validate.js';

/**
 * Small Standard Schema (v1) validators, for settings registered with the
 * `schemas` and `widen` options of `api.settings.extend`. They're available to
 * plugins as `converse.env.schemas`.
 *
 * The `~standard` shape is the one that Zod, Valibot and ArkType schemas have,
 * so these can be mixed with schemas from such a library.
 */

/**
 * @param {import('./types').StandardSchemaProps['validate']} validate
 * @returns {import('./types').StandardSchemaV1}
 */
function createSchema(validate) {
    return { '~standard': { version: 1, vendor: 'converse', validate } };
}

/**
 * Transforms a value, and never rejects it.
 * @param {(value: unknown) => unknown} fn
 */
export function coerce(fn) {
    return createSchema((value) => ({ value: fn(value) }));
}

/** Accepts `true` and `false`. */
export const boolean = createSchema((value) =>
    typeof value === 'boolean' ? { value } : reject('expected true or false'),
);

/** Accepts any string that isn't empty. */
export const string = createSchema((value) =>
    typeof value === 'string' && value ? { value } : reject('expected a non-empty string'),
);

/**
 * Accepts numbers, optionally only those from `min` up. Use `number({ min: 0 })`
 * for a non-negative number.
 * @param {{ min?: number }} [options]
 */
export function number({ min = -Infinity } = {}) {
    const expected = min === -Infinity ? 'expected a number' : `expected a number of at least ${min}`;
    return createSchema((value) => (typeof value === 'number' && value >= min ? { value } : reject(expected)));
}

/**
 * Accepts only the given values.
 * @param {ReadonlyArray<unknown>} values
 */
export function oneOf(values) {
    const names = values.map((v) => (typeof v === 'string' ? `"${v}"` : String(v)));
    return createSchema((value) =>
        values.includes(value) ? { value } : reject(`expected one of ${names.join(', ')}`),
    );
}

/**
 * Accepts a list of which every item is accepted by `schema`. Use
 * `listOf(oneOf(['a', 'b']))` for a list of allowed strings.
 * @param {import('./types').StandardSchemaV1} schema
 */
export function listOf(schema) {
    return createSchema((value, options) => {
        if (!Array.isArray(value)) return reject('expected a list');

        const results = Array.from(value, (item) => validate(schema, item, options));
        const index = results.findIndex((r) => r.issues?.length);
        return index === -1
            ? { value: results.map((r) => r.value) }
            : reject(`item ${index + 1} of the list: ${results[index].issues[0].message}`);
    });
}

/**
 * Accepts what at least one of the given schemas accepts. The first one that
 * does determines the resulting value.
 * @param {ReadonlyArray<import('./types').StandardSchemaV1>} schemas
 */
export function anyOf(schemas) {
    return createSchema((value, options) => {
        const messages = [];
        for (const schema of schemas) {
            const result = validate(schema, value, options);
            if (!result.issues?.length) return result;

            messages.push(...result.issues.map((i) => i.message));
        }
        return reject(messages.join(', or '));
    });
}
