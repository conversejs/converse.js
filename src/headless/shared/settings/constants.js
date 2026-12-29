/**
 * @typedef {Object } ConfigurationSettings
 * Converse's core configuration values
 * @property {Boolean} [allow_non_roster_messaging=false]
 * @property {Boolean} [allow_url_history_change=true]
 * @property {String} [assets_path='/dist']
 * @property {import('../types').AuthenticationMethod|Array<'login'|'external'>} [authentication='login'] - A list
 *  lets the user choose between a password and a client certificate
 * @property {Boolean} [auto_login=false] - Currently only used in connection with anonymous login
 * @property {Boolean} [reuse_scram_keys=true] - Save SCRAM keys after login to allow for future auto login
 * @property {Boolean} [auto_reconnect=true]
 * @property {String} [resource_prefix='converse.js-'] - Prefix of the generated resource
 * @property {Boolean} [retry_initial_connection=false]
 * @property {Array<String>} [blacklisted_plugins]
 * @property {Boolean} [clear_cache_on_logout=false]
 * @property {Number} [connect_timeout=30000] - Milliseconds to wait for a connection attempt to log
 *  in, and, before it, for the XEP-0156 lookup of the server's connection methods. 0 waits forever.
 * @property {Object} [connection_options]
 * @property {Boolean} [discover_connection_methods=true]
 * @property {RegExp} [geouri_regex]
 * @property {RegExp} [geouri_replacement='https://www.openstreetmap.org/?mlat=$1&mlon=$2#map=18/$1/$2']
 * @property {String} [i18n]
 * @property {String} [jid]
 * @property {Boolean} [keepalive=true]
 * @property {('debug'|'info'|'error')} [loglevel='info']
 * @property {Array<String>} [locales]
 * @property {String} [nickname]
 * @property {String} [password]
 * @property {('IndexedDB'|'localStorage')} [persistent_store='IndexedDB']
 * @property {String} [rid]
 * @property {Element} [root=window.document] - The DOM node Converse renders into. Null outside a browser.
 * @property {String} [sid]
 * @property {String} [storage_path] - Node.js only. Directory for the SQLite database.
 *  Defaults to `$XDG_STATE_HOME/converse`, or `~/.local/state/converse`.
 * @property {Boolean} [singleton=false]
 * @property {Boolean} [strict_plugin_dependencies=false]
 * @property {('fullscreen'|'embedded'|'overlayed')} [view_mode='fullscreen']
 * @property {String} [websocket_url]
 * @property {Array<String>} [whitelisted_plugins]
 */
import { IS_BROWSER } from '../../utils/environment.js';
export const DEFAULT_SETTINGS = {
    allow_non_roster_messaging: true,
    allow_url_history_change: true,
    assets_path: '/dist',
    authentication: 'login', // Available values are "login", "prebind", "anonymous" and "external", or a list of "login" and "external".
    auto_login: false, // Currently only used in connection with anonymous login
    auto_reconnect: true,
    resource_prefix: 'converse.js-',
    retry_initial_connection: false,
    blacklisted_plugins: [],
    clear_cache_on_logout: false,
    connect_timeout: 30000,
    connection_options: {},
    disable_effects: false, // Disabled UI transition effects. Mainly used for tests.
    discover_connection_methods: true,
    embed_3rd_party_media_players: true,
    geouri_regex: /https\:\/\/www.openstreetmap.org\/.*#map=[0-9]+\/([\-0-9.]+)\/([\-0-9.]+)\S*/g,
    geouri_replacement: 'https://www.openstreetmap.org/?mlat=$1&mlon=$2#map=18/$1/$2',
    i18n: undefined,
    jid: undefined,
    reuse_scram_keys: true,
    keepalive: true,
    loglevel: 'info',
    locales: [
        'af',
        'ar',
        'bg',
        'ca',
        'cs',
        'da',
        'de',
        'el',
        'en',
        'eo',
        'es',
        'eu',
        'fa',
        'fi',
        'fr',
        'gl',
        'he',
        'hi',
        'hu',
        'id',
        'it',
        'ja',
        'lt',
        'mn',
        'mr',
        'nb',
        'nl',
        'oc',
        'pl',
        'pt',
        'pt_BR',
        'ro',
        'ru',
        'sl',
        'sv',
        'ta',
        'th',
        'tr',
        'ug',
        'uk',
        'vi',
        'zh_CN',
        'zh_TW',
    ],
    nickname: undefined,
    password: undefined,
    persistent_store: 'IndexedDB',
    rid: undefined,
    root: IS_BROWSER ? window.document : null,
    sid: undefined,
    storage_path: undefined,
    singleton: false,
    strict_plugin_dependencies: false,
    stanza_timeout: 60000,
    view_mode: 'fullscreen',
    websocket_url: undefined,
    whitelisted_plugins: [],
};

/**
 * Settings that have been removed, with what to use instead, so that Converse
 * can say so rather than silently ignore them.
 * @type {Record<string, string>}
 */
export const REMOVED_SETTINGS = {
    credentials_url:
        'Supply the credentials from a plugin instead, see https://conversejs.org/docs/development/plugin-development/#credential-sources',
};
