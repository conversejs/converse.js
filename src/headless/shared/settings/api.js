/**
 * @typedef {import('@converse/skeletor').Model} Model
 */
import { validateSetting } from './schema.js';
import {
    extendAppSettings,
    getAppSetting,
    getAppSettings,
    registerListener,
    unregisterListener,
    updateAppSettings,
} from './utils.js';

/**
 * This grouping allows access to the
 * [configuration settings](/docs/configuration/#configuration-settings)
 * of Converse.
 *
 * @namespace _converse.api.settings
 * @memberOf _converse.api
 */
export const settings_api = {
    /**
     * Allows new configuration settings to be specified, or new default values for
     * existing configuration settings to be specified.
     *
     * Note, calling this method *after* converse.initialize has been
     * called will *not* change the initialization settings provided via
     * `converse.initialize`.
     *
     * @method api.settings.extend
     * @param {Record<string, any>} settings The configuration settings
     * @param {object} [options]
     * @param {string[]} [options.deep_merge] Keys of object-valued settings whose
     *  user-provided value should be *deep-merged* onto the default (so unspecified
     *  sub-keys keep their default), instead of replacing the default object
     *  wholesale. Only valid for plain-object settings.
     * @param {Record<string, import('./types').StandardSchemaV1>} [options.schemas]
     *  What each setting accepts, as [Standard Schemas](https://standardschema.dev).
     *  `converse.env.schemas` has helpers to write them. If `converse.initialize` is
     *  given an invalid value, it rejects and Converse doesn't start. The default
     *  has to be valid too.
     * @param {Record<string, import('./types').StandardSchemaV1>} [options.widen]
     *  Additional values to accept for settings that already have a schema. List the
     *  plugin that registers the setting in your plugin's `dependencies`.
     * @throws {Error} If a value is invalid, and Converse has already started.
     * @example
     * api.settings.extend({
     *    'enable_foo': true
     * });
     *
     * // The user can then override the default value of the configuration setting when
     * // calling `converse.initialize`.
     * converse.initialize({
     *     'enable_foo': false
     * });
     * @example
     * // Deep-merge an object setting: a partial override fills in rather than
     * // replaces, so `converse.initialize({ visible_toolbar_buttons: { call: true } })`
     * // keeps every other default button.
     * api.settings.extend(
     *     { 'visible_toolbar_buttons': { call: false, emoji: true, fileupload: true } },
     *     { deep_merge: ['visible_toolbar_buttons'] }
     * );
     * @example
     * // Declare what a setting accepts
     * const { boolean, oneOf, anyOf } = converse.env.schemas;
     * api.settings.extend(
     *     { 'show_previews': true },
     *     { schemas: { 'show_previews': anyOf([boolean, oneOf(['contacts'])]) } }
     * );
     * @example
     * // Add a theme to the ones that can be chosen
     * const ocean = converse.env.schemas.oneOf(['ocean']);
     * api.settings.extend({}, { widen: { 'theme': ocean, 'dark_theme': ocean } });
     */
    extend(settings, options) {
        return extendAppSettings(settings, options);
    },

    /**
     * @method _converse.api.settings.get
     * @param {string} [key]
     * @returns {*} Value of the particular configuration setting, or all
     *  settings if no key was specified.
     * @example api.settings.get("play_sounds");
     */
    get(key) {
        return key ? getAppSetting(key) : getAppSettings();
    },

    /**
     * Set one or many configuration settings.
     *
     * Note, this is not an alternative to calling {@link converse.initialize}, which still needs
     * to be called. Generally, you'd use this method after Converse is already
     * running and you want to change the configuration on-the-fly.
     *
     * @method _converse.api.settings.set
     * @param { Object | string } [settings_or_key]
     *  An object containing configuration settings.
     *  Alternatively to passing in an object, you can pass in a key and a value.
     * @param { string } [value]
     * @throws {Error} If a value is invalid, in which case nothing is changed.
     * @example api.settings.set("play_sounds", true);
     * @example
     * api.settings.set({
     *     "play_sounds": true,
     *     "hide_offline_users": true
     * });
     */
    set(settings_or_key, value) {
        updateAppSettings(settings_or_key, value);
    },

    /**
     * Check a value against the setting's schema, without setting or logging
     * anything. Meant for values from outside, such as a user's choice. A
     * setting without a schema has no valid values.
     *
     * @method _converse.api.settings.validate
     * @param {string} key
     * @param {unknown} value
     * @returns {import('./types').StandardResult} Either the `value` to use, or
     *  the `issues` which make it invalid.
     * @example
     * const { value, issues } = api.settings.validate('play_sounds', 'yes');
     * if (issues) log.warn(issues.map((i) => i.message).join(', '));
     */
    validate(key, value) {
        return validateSetting(key, value);
    },

    /**
     * The `listen` namespace exposes methods for creating event listeners
     * (aka handlers) for events related to settings.
     *
     * @namespace _converse.api.settings.listen
     * @memberOf _converse.api.settings
     */
    listen: {
        /**
         * Register an event listener for the passed in event.
         * @method _converse.api.settings.listen.on
         * @param { ('change') } name - The name of the event to listen for.
         *  Currently there is only the 'change' event.
         * @param { Function } handler - The event handler function
         * @param {Record<string, any>} [context] - The context of the `this` attribute of the
         *  handler function.
         * @example api.settings.listen.on('change', callback);
         */
        on(name, handler, context) {
            registerListener(name, handler, context);
        },

        /**
         * To stop listening to an event, you can use the `not` method.
         * @method _converse.api.settings.listen.not
         * @param { String } name The event's name
         * @param { Function } handler The callback method that is to no longer be called when the event fires
         * @example api.settings.listen.not('change', callback);
         */
        not(name, handler) {
            unregisterListener(name, handler);
        },
    },
};
