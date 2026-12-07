import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { serveStatic } from './vitest/serve-static.js';

const root = path.dirname(fileURLToPath(import.meta.url));
const abs = (p) => path.join(root, p);

const setupFiles = [abs('vitest/setup.jasmine-shim.js'), abs('vitest/setup.converse.js')];

// Files living under tests/ dirs that are NOT specs (helpers + generated artifacts).
const commonExclude = [
    '**/node_modules/**',
    '**/tests/mock.js', // shared test helpers
    '**/omemo-views/tests/utils.js', // omemo-views test helper (no describe/it)
    '**/voice-messages/tests/utils.js', // voice-messages test helper (no describe/it)
    '**/microblog/tests/utils.js', // microblog test helper (no describe/it)
    '**/apps/social/tests/utils.js', // app-social test helper (no describe/it)
    '**/__screenshots__/**', // vitest browser-mode failure screenshots
    '**/.vitest-attachments/**',
];

// Each project needs its OWN browser config object: Vitest tags each browser
// `instance` with its project name in place, so sharing one object/array across
// both projects collides ("project name 'main (chromium)' was already defined")
// when running them together via `vitest run`. A factory hands out fresh objects.
const makeBrowser = () => ({
    enabled: true,
    provider: playwright(),
    headless: true,
    instances: [{ browser: 'chromium' }],
});

export default defineConfig({
    resolve: {
        // Specs import the prebuilt bundle by relative path, but the depth is
        // inconsistent (some use one `../` too many and only resolved under Karma's
        // `/base/` URL prefix). Resolve the bundles by basename, depth-independent.
        alias: [
            { find: /(?:\.\.\/)+dist\/converse\.js$/, replacement: abs('dist/converse.js') },
            {
                find: /(?:\.\.\/)+dist\/converse-headless\.js$/,
                replacement: abs('src/headless/dist/converse-headless.js'),
            },
            // Source modules import siblings by the bare `shared/...` specifier that the
            // bundler resolves via tsconfig's baseUrl. Specs that exercise a source module
            // directly (rather than the prebuilt bundle) need the same mapping.
            { find: /^shared\//, replacement: abs('src/web/shared/') },
        ],
    },
    optimizeDeps: {
        // The specs import the 3.5MB prebuilt ESM bundle by relative path; keep
        // the dep optimizer from crawling/pre-bundling it and its locale chunks.
        exclude: ['@converse/headless'],
    },
    test: {
        globals: true,
        restoreMocks: true, // match Jasmine's per-spec spyOn restoration
        dangerouslyIgnoreUnhandledErrors: false,
        testTimeout: 7000,
        setupFiles,
        sequence: { shuffle: false },
        fileParallelism: false, // suite shares global #conversejs / storage state
        isolate: true, // Reload the page per test file
        projects: [
            {
                extends: true,
                plugins: [serveStatic({ '/dist': abs('dist'), '/base': root })],
                test: {
                    name: 'main',
                    include: ['src/**/tests/**/*.js', 'src/**/tests/*.js'],
                    exclude: [
                        'src/headless/**',
                        'src/daemon/**',
                        'src/cli/**',
                        '**/*.node.js',
                        '**/*.prosody.js',
                        ...commonExclude,
                    ],
                    browser: makeBrowser(),
                },
            },
            {
                extends: true,
                root: abs('src/headless'),
                plugins: [serveStatic({ '/dist': abs('src/headless/dist'), '/base': root })],
                test: {
                    name: 'headless',
                    include: ['**/tests/**/*.js', '**/tests/*.js'],
                    // The shims are Node-only; they're covered by the
                    // `headless-node` project below, as are the `.node.js`
                    // specs, which import those shims directly.
                    exclude: ['shims/**', '**/*.node.js', '**/*.prosody.js', ...commonExclude],
                    browser: makeBrowser(),
                },
            },
            {
                // Runs under Node rather than a browser, covering the shims that
                // stand in for the browser DOM there. Deliberately does not
                // extend the root config: those setup files inject stylesheets
                // and a Jasmine compatibility layer that only make sense in a
                // page, and the aliases point at the browser bundles.
                extends: false,
                root: abs('src/headless'),
                test: {
                    name: 'headless-node',
                    environment: 'node',
                    // The shims, plus the DOM-free utils that only they make
                    // usable off-browser. Both also run in the `headless`
                    // project, which is the point: they're isomorphic.
                    //
                    // Plugin specs suffixed `.node.js` opt in here too. They
                    // import plugin modules directly rather than the browser
                    // bundle, and exist to pin that a plugin's logic carries no
                    // hidden dependency on the DOM.
                    include: ['shims/tests/**/*.js', 'utils/tests/**/*.js', 'plugins/**/tests/*.node.js'],
                    exclude: [...commonExclude],
                },
            },
            {
                // The daemon and its clients are Node programs. Their specs
                // import `@converse/headless` by package name, which the `node`
                // export condition resolves to the source tree, so they need no
                // headless rebuild. Not extending the root config, for the same
                // reasons as `headless-node` above.
                extends: false,
                root: abs('src'),
                test: {
                    name: 'daemon',
                    environment: 'node',
                    include: ['daemon/tests/**/*.js', 'cli/tests/**/*.js'],
                    exclude: [
                        '**/tests/harness.js',
                        '**/tests/account.js',
                        '**/tests/run.js',
                        '**/tests/real-server.js',
                        '**/tests/fake-server.js',
                        '**/tests/xmpp-server.js',
                        '**/*.prosody.js',
                        ...commonExclude,
                    ],
                },
            },
            {
                // Specs suffixed `.prosody.js` run against a real Prosody in
                // Docker (tests/prosody), which the global setup starts if it
                // isn't running. Kept out of `test:all`, which mustn't need
                // Docker: run them with `npm run test:prosody`.
                extends: false,
                root: abs('src'),
                test: {
                    name: 'prosody',
                    environment: 'node',
                    include: ['**/tests/*.prosody.js'],
                    exclude: [...commonExclude],
                    globalSetup: [abs('tests/prosody/global-setup.js')],
                    testTimeout: 60000,
                    hookTimeout: 60000,
                },
            },
        ],
    },
});
