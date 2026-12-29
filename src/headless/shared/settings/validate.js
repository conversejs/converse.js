/**
 * @param {string} message
 * @returns {import('./types').StandardResult}
 */
export const reject = (message) => ({ issues: [{ message }] });

/**
 * Run a schema, which may come from a third-party plugin. Settings are checked
 * synchronously, so an async schema counts as a rejection, as does one that throws.
 * @param {import('./types').StandardSchemaV1} schema
 * @param {unknown} value
 * @param {import('./types').StandardOptions} [options]
 * @returns {import('./types').StandardResult}
 */
export function validate(schema, value, options) {
    try {
        const result = schema['~standard'].validate(value, options);
        if (!(result instanceof Promise)) return result;

        result.catch(() => {}); // Its outcome is ignored, so a rejection has to be too
        return reject('async schemas are not supported');
    } catch (e) {
        return reject(`the schema failed with "${e}"`);
    }
}
