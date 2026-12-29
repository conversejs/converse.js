import mock from './mock.js';
import converse from '../../../../dist/converse.js';

const DELAY = { valid: [300, 0, -1], invalid: ['300', NaN] };
const THEME = { valid: ['classic', 'cyberpunk', 'dracula', 'nordic'], invalid: ['ocean', '', 1] };

/** The values that the UI plugins' settings accept and reject. */
const VALUES = {
    auto_away: DELAY,
    auto_xa: DELAY,
    dark_theme: THEME,
    hide_offline_users: { valid: [true, false], invalid: ['yes'] },
    notify_all_room_messages: { valid: [true, false, [], ['room@muc.montague.lit']], invalid: ['all', [1]] },
    play_sounds: { valid: [true, false], invalid: ['yes'] },
    render_media: { valid: [true, false, [], ['imgur.com']], invalid: ['imgur.com', [null]] },
    show_desktop_notifications: { valid: [true, false, 'all'], invalid: ['none'] },
    theme: THEME,
};

describe('The settings of the UI plugins', function () {
    it(
        'are checked against their schemas',
        mock.initConverse(converse, [], {}, (_converse) => {
            const { api } = _converse;
            for (const [key, { valid, invalid }] of Object.entries(VALUES)) {
                for (const value of valid) {
                    expect(api.settings.validate(key, value), key).toEqual({ value });
                }
                for (const value of invalid) {
                    expect(api.settings.validate(key, value).issues?.length, `${key}: ${value}`).toBe(1);
                }
            }
        }),
    );

    it(
        "accept the integrator's own theme for both light and dark mode",
        mock.initConverse(converse, [], { theme: 'ocean' }, (_converse) => {
            const { api } = _converse;
            expect(api.settings.validate('theme', 'ocean')).toEqual({ value: 'ocean' });
            expect(api.settings.validate('dark_theme', 'ocean')).toEqual({ value: 'ocean' });

            api.settings.set('dark_theme', 'reef');
            expect(api.settings.validate('theme', 'reef')).toEqual({ value: 'reef' });

            // They stay valid once another theme is set
            api.settings.set({ theme: 'classic', dark_theme: 'dracula' });
            expect(api.settings.validate('theme', 'ocean')).toEqual({ value: 'ocean' });

            expect(() => api.settings.set('dark_theme', 42)).toThrow('Invalid value for setting "dark_theme"');
        }),
    );
});
