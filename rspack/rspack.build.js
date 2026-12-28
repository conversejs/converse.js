import fs from 'fs';
import { rspack } from '@rspack/core';
import path from 'path';
import { merge } from 'webpack-merge';
import common, { __dirname, scssRule } from '../rspack/rspack.common.js';
import IgnoreChunkImportsPlugin from './ignore-chunk-imports.js';

// The sponsor logos shown in the web UI's footer. They live in the
// conversejs/media repo, which `make media` checks out into `media/`.
const SPONSOR_LOGOS = ['blokt.png', 'blokt-invert.png', 'litslink-light.svg', 'litslink-dark.svg'];

// Without a checkout the build leaves the logos out. With one, a missing logo is an error.
const has_media = fs.existsSync(path.resolve(__dirname, '../media'));

const buildConfig = (_env, argv) => {
    const isDev = argv?.mode === 'development';

    return merge(common, {
        mode: isDev ? 'development' : 'production',
        entry: {
            'converse': path.resolve(__dirname, '../src/web/index.js'),
            'converse.min': path.resolve(__dirname, '../src/web/index.js'),
        },
        devtool: isDev ? 'cheap-module-source-map' : 'source-map',
        output: {
            module: true,
            chunkFormat: 'module',
            chunkLoading: 'import',
            filename: '[name].js',
            chunkFilename: 'chunkjs/[name].js',
            library: {
                type: 'module',
            },
        },
        optimization: {
            minimize: !isDev,
            moduleIds: 'named',
            minimizer: [
                new rspack.SwcJsMinimizerRspackPlugin({
                    test: /\.min\.js$/,
                    minimizerOptions: {
                        module: true,
                        minify: true,
                        mangle: true,
                        compress: {
                            drop_debugger: process.env.DROP_DEBUGGER === 'true',
                            passes: 2,
                        },
                        format: {
                            comments: false,
                        },
                    },
                }),
            ],
        },
        module: {
            noParse: [/\.wasm$/, /\.map$/, /\.esm\.js$/],
            rules: [
                {
                    test: /converse-headless/,
                    parser: {
                        url: false,
                    },
                },
                {
                    test: /converse-headless/,
                    parser: {
                        url: false,
                    },
                },
                {
                    test: /\.(js|ts)$/,
                    use: [
                        {
                            loader: 'minify-html-literals-loader',
                        },
                    ],
                },
                scssRule(rspack.CssExtractRspackPlugin.loader),
            ],
        },
        resolve: {
            fallback: {
                fs: false,
                path: false,
                crypto: false,
            },
            modules: [path.resolve(__dirname, '../node_modules/'), path.resolve(__dirname, '../src/web/')],
        },
        plugins: [
            new IgnoreChunkImportsPlugin(),
            new rspack.IgnorePlugin({
                resourceRegExp: /curve25519_compiled\.wasm$/,
            }),
            new rspack.CssExtractRspackPlugin({
                filename: '../dist/converse.css',
            }),
            new rspack.CopyRspackPlugin({
                patterns: [
                    {
                        from: 'node_modules/strophe.js/dist/shared-connection-worker.js',
                        to: 'shared-connection-worker.js',
                    },
                    {
                        from: `node_modules/libomemo.js/dist/${isDev ? 'libomemo.esm.js' : 'libomemo.esm.min.js'}`,
                        to: 'libomemo.esm.min.js',
                    },
                    { from: 'sounds', to: 'sounds' },
                    { from: 'images/favicon.ico', to: 'images/favicon.ico' },
                    { from: 'images/custom_emojis', to: 'images/custom_emojis' },
                    { from: 'logo/conversejs-filled-192.png', to: 'images/logo' },
                    { from: 'logo/conversejs-filled-512.png', to: 'images/logo' },
                    { from: 'logo/conversejs-filled-192.svg', to: 'images/logo' },
                    { from: 'logo/conversejs-filled-512.svg', to: 'images/logo' },
                    { from: 'logo/conversejs-filled.svg', to: 'images/logo' },
                    { from: 'logo/conversejs-gold-gradient.svg', to: 'images/logo' },
                    ...SPONSOR_LOGOS.map((name) => ({
                        from: `media/logos/${name}`,
                        to: 'images/sponsors',
                        noErrorOnMissing: !has_media,
                    })),
                    { from: 'src/web/shared/styles/webfonts', to: 'webfonts' },
                    { from: 'manifest.json', to: 'manifest.json' },
                    { from: 'src/headless/plugins/emoji/emoji.json', to: 'emoji.json' },
                ],
            }),
        ],
    });
};

export default buildConfig;
