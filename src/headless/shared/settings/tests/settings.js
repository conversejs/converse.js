import { initConverse } from '../../../tests/mock.js';
import converse from '../../../dist/converse-headless.js';

describe('The "settings" API', function () {
    it(
        "has methods 'get' and 'set' to set configuration settings",
        initConverse(converse, null, { loglevel: 'debug' }, (_converse) => {
            const { api } = _converse;

            expect(Object.keys(api.settings)).toEqual(['extend', 'get', 'set', 'validate', 'listen']);
            expect(api.settings.get('loglevel')).toBe('debug');
            api.settings.set('loglevel', 'warn');
            expect(api.settings.get('loglevel')).toBe('warn');
            api.settings.set({ 'loglevel': 'error' });
            expect(api.settings.get('loglevel')).toBe('error');

            // Only whitelisted settings allowed.
            expect(typeof api.settings.get('non_existing')).toBe('undefined');
            api.settings.set('non_existing', true);
            expect(typeof api.settings.get('non_existing')).toBe('undefined');
        }),
    );

    it(
        "extended via settings.extend don't override settings passed in via converse.initialize",
        initConverse(converse, [], { 'emoji_categories': { 'travel': ':rocket:' } }, (_converse) => {
            expect(_converse.api.settings.get('emoji_categories')?.travel).toBe(':rocket:');

            // Test that the extend command doesn't override user-provided site
            // settings (i.e. settings passed in via converse.initialize).
            _converse.api.settings.extend({ 'emoji_categories': { 'travel': ':motorcycle:', 'food': ':burger:' } });

            expect(_converse.api.settings.get('emoji_categories')?.travel).toBe(':rocket:');
            expect(_converse.api.settings.get('emoji_categories')?.food).toBe(undefined);
        }),
    );

    it(
        'only overrides the passed in properties',
        initConverse(
            converse,
            [],
            {
                'root': document.createElement('div').attachShadow({ 'mode': 'open' }),
                'emoji_categories': { 'travel': ':rocket:' },
            },
            (_converse) => {
                expect(_converse.api.settings.get('emoji_categories')?.travel).toBe(':rocket:');

                // Test that the extend command doesn't override user-provided site
                // settings (i.e. settings passed in via converse.initialize).
                _converse.api.settings.extend({
                    'emoji_categories': { 'travel': ':motorcycle:', 'food': ':burger:' },
                });

                expect(_converse.api.settings.get('emoji_categories').travel).toBe(':rocket:');
                expect(_converse.api.settings.get('emoji_categories').food).toBe(undefined);
            },
        ),
    );

    it(
        'deep-merges a partial site override onto the default when the key opts in',
        initConverse(converse, [], { 'deep_buttons': { 'call': false } }, (_converse) => {
            const { api } = _converse;
            // Register a new object setting, opting it into deep-merge. The site value
            // passed via converse.initialize only specifies `call`.
            api.settings.extend(
                { 'deep_buttons': { 'call': true, 'emoji': true, 'fileupload': true } },
                { deep_merge: ['deep_buttons'] },
            );

            const buttons = api.settings.get('deep_buttons');
            expect(buttons.call).toBe(false); // the site override wins
            expect(buttons.emoji).toBe(true); // default preserved, not dropped
            expect(buttons.fileupload).toBe(true); // default preserved, not dropped
        }),
    );

    it(
        'still replaces an object setting wholesale when the key did not opt in',
        initConverse(converse, [], { 'replace_buttons': { 'call': false } }, (_converse) => {
            const { api } = _converse;
            api.settings.extend({ 'replace_buttons': { 'call': true, 'emoji': true } });

            const buttons = api.settings.get('replace_buttons');
            expect(buttons.call).toBe(false); // the site override wins
            expect(buttons.emoji).toBe(undefined); // default dropped (replace semantics)
        }),
    );

    it(
        'patches the current value on set() for a deep-merge key instead of clobbering it',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            api.settings.extend(
                { 'patch_buttons': { 'call': true, 'emoji': true } },
                { deep_merge: ['patch_buttons'] },
            );

            api.settings.set('patch_buttons', { 'call': false });
            expect(api.settings.get('patch_buttons')).toEqual({ 'call': false, 'emoji': true });
        }),
    );
});

describe('Settings schemas', function () {
    const { anyOf, boolean, coerce, listOf, number, oneOf, string } = converse.env.schemas;

    // Only loaded by the specs that whitelist them
    let cleanups = 0;
    converse.plugins.add('test-schema-owner', {
        initialize() {
            this._converse.api.listen.on('cleanup', () => cleanups++);
            this._converse.api.settings.extend(
                { schema_sounds: true, schema_delay: 0, schema_mode: 'day' },
                {
                    schemas: {
                        schema_sounds: boolean,
                        schema_delay: number({ min: 0 }),
                        schema_mode: oneOf(['day']),
                    },
                },
            );
        },
    });
    converse.plugins.add('test-schema-widener', {
        dependencies: ['test-schema-owner'],
        initialize() {
            this._converse.api.settings.extend({}, { widen: { schema_mode: oneOf(['night']) } });
        },
    });
    converse.plugins.add('test-schema-only', {
        initialize() {
            this._converse.api.settings.extend({}, { schemas: { priority: number() } });
        },
    });
    const whitelisted_plugins = ['test-schema-owner', 'test-schema-widener'];

    it(
        'make converse.initialize reject before logging in, naming every invalid setting',
        initConverse(converse, [], {}, async (_converse) => {
            const login = vi.spyOn(_converse.api.user, 'login');
            const settings = {
                whitelisted_plugins,
                bosh_service_url: 'montague.lit/http-bind',
                auto_login: true,
                jid: 'romeo@montague.lit',
                password: 'secret',
            };
            await expect(converse.initialize({ ...settings, schema_sounds: 'loud', schema_delay: -1 })).rejects.toThrow(
                'Config Error: Invalid value for setting "schema_sounds": expected true or false\n' +
                    'Invalid value for setting "schema_delay": expected a number of at least 0',
            );
            expect(login).not.toHaveBeenCalled();
            expect(cleanups).toBe(1);
        }),
    );

    it(
        'are checked when registered for a setting that already exists',
        initConverse(converse, [], {}, async () => {
            const settings = { whitelisted_plugins: ['test-schema-only'], bosh_service_url: 'montague.lit/http-bind' };
            await expect(converse.initialize({ ...settings, priority: 'high' })).rejects.toThrow('"priority"');
        }),
    );

    it(
        'let converse.initialize take a value that another plugin adds',
        initConverse(converse, [], { whitelisted_plugins, schema_mode: 'night' }, (_converse) => {
            expect(_converse.api.settings.get('schema_mode')).toBe('night');
        }),
    );

    it(
        'make api.settings.set throw for an invalid value, without changing anything',
        initConverse(converse, [], { whitelisted_plugins }, (_converse) => {
            const { api } = _converse;
            expect(() => api.settings.set({ schema_delay: 5, schema_sounds: 'loud' })).toThrow('"schema_sounds"');
            expect(api.settings.get('schema_delay')).toBe(0);
            expect(api.settings.get('schema_sounds')).toBe(true);
        }),
    );

    it(
        'can be widened by another plugin',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            api.settings.extend({ schema_color: 'red' }, { schemas: { schema_color: oneOf(['red']) } });
            expect(api.settings.validate('schema_color', 'blue').issues.length).toBe(1);

            api.settings.extend({}, { widen: { schema_color: oneOf(['blue']) } });
            expect(api.settings.validate('schema_color', 'red')).toEqual({ value: 'red' });
            expect(api.settings.validate('schema_color', 'blue')).toEqual({ value: 'blue' });
            expect(api.settings.validate('schema_color', 'green')).toEqual({
                issues: [{ message: 'expected one of "red", or expected one of "blue"' }],
            });
        }),
    );

    it(
        'are used by api.settings.validate, which neither logs nor sets anything',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            const warn = vi.spyOn(converse.env.log, 'warn');
            const schema = anyOf([boolean, listOf(string)]);
            api.settings.extend({ schema_media: true, no_schema: true }, { schemas: { schema_media: schema } });

            expect(api.settings.validate('schema_media', ['a.org'])).toEqual({ value: ['a.org'] });
            expect(api.settings.validate('schema_media', ['a.org', 1]).issues.length).toBe(1);
            expect(api.settings.validate('no_schema', true).issues.length).toBe(1);
            expect(api.settings.get('schema_media')).toBe(true);
            expect(warn).not.toHaveBeenCalled();
        }),
    );

    it(
        'make api.settings.extend throw once Converse has started, but still set the valid values',
        initConverse(converse, [], { late_sounds: 'loud', late_delay: 5 }, (_converse) => {
            const { api } = _converse;
            const extend = () =>
                api.settings.extend({ late_sounds: true, late_delay: 0 }, { schemas: { late_sounds: boolean } });
            expect(extend).toThrow('"late_sounds"');
            expect(api.settings.get('late_delay')).toBe(5);
            expect(api.settings.get('late_sounds')).toBe(undefined);
        }),
    );

    it(
        'can be registered for an existing setting that is unset, or whose value they transform',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            const langs = ['de', 'en', 'fr'];
            api.settings.extend({ existing_unset: undefined, existing_langs: langs });

            const onlyEnglish = coerce((v) => v.filter((lang) => lang === 'en'));
            api.settings.extend({}, { schemas: { existing_unset: string, existing_langs: onlyEnglish } });
            expect(api.settings.get('existing_unset')).toBe(undefined);
            expect(api.settings.get('existing_langs')).toEqual(['en']);
            expect(langs).toEqual(['de', 'en', 'fr']);
        }),
    );

    it(
        'reject a value when they throw or are async, and a list with a hole in it',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            const async_schema = {
                '~standard': { version: 1, vendor: 'test', validate: () => Promise.reject(new Error('async')) },
            };
            api.settings.extend(
                {},
                {
                    schemas: {
                        schema_trim: coerce((v) => v.trim()),
                        schema_async: async_schema,
                        schema_list: listOf(string),
                    },
                },
            );
            expect(api.settings.validate('schema_trim', null).issues.length).toBe(1);
            expect(api.settings.validate('schema_async', 'b').issues.length).toBe(1);
            // eslint-disable-next-line no-sparse-arrays
            expect(api.settings.validate('schema_list', ['a.org', , 'b.org']).issues.length).toBe(1);
        }),
    );

    it(
        'check the merged value of a deep-merge setting',
        initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            const hasBoth = (v) => 'call' in v && 'emoji' in v;
            const validate = (value) => (hasBoth(value) ? { value } : { issues: [{ message: 'incomplete' }] });
            api.settings.extend(
                { merged_buttons: { call: true, emoji: true } },
                {
                    deep_merge: ['merged_buttons'],
                    schemas: { merged_buttons: { '~standard': { version: 1, vendor: 'test', validate } } },
                },
            );
            api.settings.set('merged_buttons', { call: false });
            expect(api.settings.get('merged_buttons')).toEqual({ call: false, emoji: true });
        }),
    );

    it(
        'cover the settings of the headless plugins',
        initConverse(converse, [], {}, (_converse) => {
            const isValid = (key, value) => !_converse.api.settings.validate(key, value).issues;

            for (const value of [[], ['received', 'displayed', 'acknowledged']]) {
                expect(isValid('send_chat_markers', value)).toBe(true);
            }
            expect(isValid('send_chat_markers', ['seen'])).toBe(false);
            expect(isValid('send_chat_markers', false)).toBe(false);

            for (const value of [true, false, [], ['active', 'composing', 'gone', 'inactive', 'paused']]) {
                expect(isValid('send_chat_state_notifications', value)).toBe(true);
            }
            expect(isValid('send_chat_state_notifications', ['typing'])).toBe(false);

            for (const value of ['presence', 'public', true, false, null, undefined, '', 0]) {
                expect(isValid('send_entity_time', value)).toBe(true);
            }
            expect(isValid('send_entity_time', 'pubic')).toBe(false);
        }),
    );
});

describe('Configuration settings', function () {
    describe('when set', function () {
        it(
            'will trigger a change event for which listeners can be registered',
            initConverse(converse, [], {}, function (_converse) {
                const { api } = _converse;
                let changed;
                const callback = (o) => {
                    changed = o;
                };
                api.settings.listen.on('change', callback);

                expect(api.settings.get('allow_non_roster_messaging')).toBe(true);

                api.settings.set('allow_non_roster_messaging', false);
                expect(changed).toEqual({ allow_non_roster_messaging: false });

                api.settings.set('allow_non_roster_messaging', true);
                expect(changed).toEqual({ allow_non_roster_messaging: true });

                api.settings.listen.not('change', callback);

                api.settings.set('allow_non_roster_messaging', false);
                expect(changed).toEqual({ allow_non_roster_messaging: true });

                api.settings.listen.on('change:clear_cache_on_logout', callback);

                expect(api.settings.get('clear_cache_on_logout')).toBe(false);
                api.settings.set('clear_cache_on_logout', true);
                expect(changed).toEqual(true);

                api.settings.set('clear_cache_on_logout', false);
                expect(changed).toEqual(false);
            }),
        );
    });

    describe('the assets_path setting', function () {
        it(
            'has its trailing slash stripped when passed in via converse.initialize',
            initConverse(converse, [], { assets_path: '/dist/' }, function (_converse) {
                expect(_converse.api.settings.get('assets_path')).toBe('/dist');
            }),
        );

        it(
            'has its trailing slash stripped when updated at runtime',
            initConverse(converse, [], {}, function (_converse) {
                const { api } = _converse;

                api.settings.set('assets_path', '/cdn/assets/');
                expect(api.settings.get('assets_path')).toBe('/cdn/assets');

                // Multiple trailing slashes are collapsed, the rest is left intact.
                api.settings.set({ assets_path: '/cdn/assets//' });
                expect(api.settings.get('assets_path')).toBe('/cdn/assets');

                // A path without a trailing slash is left untouched.
                api.settings.set('assets_path', '/dist');
                expect(api.settings.get('assets_path')).toBe('/dist');
            }),
        );
    });
});
