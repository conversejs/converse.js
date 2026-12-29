import { _converse, api, constants, converse } from '@converse/headless';
import app_api from './api.js';
import ConverseRoot from './root.js';
import { createThemeSchema, ensureElement, retryConnection, retryConnectionOnceVisible } from './utils.js';
import { routeApp, syncAppToHash, clearAppRoutes } from './routing.js';
import { initPendingXMPPURI, routeXMPPURI, registerProtocolHandlerIfEnabled } from './protocol-handler.js';
import { addHelpShortcut, onKeyDown, shortcuts } from './shortcuts.js';
import { removeLiveRegion } from 'utils/accessibility.js';
import './background.js';
import './pending-invitation.js';
import './app-container.js';
import './shortcuts-modal.js';

converse.plugins.add('converse-rootview', {
    initialize() {
        Object.assign(_converse.api, app_api);

        // Configuration values for this plugin
        // ====================================
        // Refer to docs/source/configuration.rst for explanations of these
        // configuration settings.
        const theme_schema = createThemeSchema();
        api.settings.extend(
            {
                apps: ['chat', 'social'], // Apps offered in the switcher
                auto_insert: true,
                dark_theme: 'dracula',
                enable_keyboard_shortcuts: true,
                // When true, reflect in-app navigation in `location.hash` so the browser
                // back/forward buttons and shareable/deep links work.
                enable_url_routing: false,
                // When true, ask the browser on login to route XEP-0147 `xmpp:` links to this Converse instance
                // Integrators who need to prompt from a user gesture (e.g. Firefox requires one) can instead call
                // `api.protocolHandler.register()` from a button.
                register_protocol_handler: false,
                // Languages for which the UI is right-to-left
                rtl_langs: ['ar', 'fa', 'he', 'ug'],
                // XMPP apps suggested to someone who opens a shareable link while
                // logged out: the first one for their platform, or all of them
                // when it's unknown. An empty list hides the suggestions.
                shareable_link_apps: [
                    { name: 'Conversations', url: 'https://conversations.im/', platforms: ['Android'] },
                    {
                        name: 'Converse Desktop',
                        url: 'https://github.com/conversejs/converse-desktop',
                        platforms: ['Windows', 'macOS', 'Linux'],
                    },
                    { name: 'Monal', url: 'https://monal-im.org/', platforms: ['iOS', 'macOS'] },
                    { name: 'Gajim', url: 'https://gajim.org/', platforms: ['Windows', 'Linux'] },
                    { name: 'Dino', url: 'https://dino.im/', platforms: ['Linux'] },
                ],
                // The page shareable invitation links point at, with the JID in the
                // fragment. An empty value turns them off.
                shareable_link_url: 'https://chat.conversejs.org/',
                show_background: false,
                theme: 'classic',
            },
            { schemas: { dark_theme: theme_schema, theme: theme_schema } },
        );

        api.listen.on('chatBoxesInitialized', ensureElement);

        // Optional URL routing for the app switcher (no-ops unless
        // `enable_url_routing`). The Social app wires its own sub-routes.
        addEventListener('hashchange', routeApp);
        api.listen.on('connected', routeApp);
        api.listen.on('reconnected', routeApp);
        api.listen.on('appSwitch', syncAppToHash);
        api.listen.on('clearSession', (/** @type {import('@converse/headless').ClearSessionReason} */ reason) => {
            // The apps keep their routes while an anonymous session reconnects.
            if (reason !== constants.ANONYMOUS_RESET) clearAppRoutes();
        });

        // XEP-0147 `xmpp:` links handed over by the browser's protocol handler,
        // and shareable links to this page.
        initPendingXMPPURI();
        addEventListener('hashchange', routeXMPPURI);
        // An invite to register doesn't wait for the connection.
        api.listen.on('pluginsInitialized', routeXMPPURI);
        api.listen.on('connected', routeXMPPURI);
        api.listen.on('reconnected', routeXMPPURI);
        api.listen.on('connected', registerProtocolHandlerIfEnabled);

        // The network coming back, or the page being brought to the foreground
        // again, are hints that a connection can be made now.
        addEventListener('online', retryConnection);
        document.addEventListener('visibilitychange', retryConnectionOnceVisible);

        addHelpShortcut();
        document.addEventListener('keydown', onKeyDown);
        api.listen.on('cleanup', () => {
            removeEventListener('online', retryConnection);
            document.removeEventListener('visibilitychange', retryConnectionOnceVisible);
            document.removeEventListener('keydown', onKeyDown);
            shortcuts.clear();
            removeLiveRegion();
        });

        // Only define the element now, otherwise it it's already in the DOM
        // before `converse.initialized` has been called it will render too
        // early.
        api.elements.define('converse-root', ConverseRoot);
    },
});
