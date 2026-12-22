import { fileURLToPath } from 'url';
import path, { dirname } from 'path';
import { rspack } from '@rspack/core';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export { __dirname };

/**
 * Creates the rule that compiles stylesheets. Each config that bundles
 * stylesheets adds it once. It's not in the common config, because
 * webpack-merge concatenates rules, so that a config with its own `.scss` rule
 * would compile every stylesheet twice.
 *
 * @param {string} output_loader - The loader that receives the compiled CSS
 */
export const scssRule = (output_loader) => ({
    test: /\.scss$/,
    use: [
        output_loader,
        {
            loader: 'css-loader',
            options: {
                url: false,
                sourceMap: true,
            },
        },
        {
            loader: 'postcss-loader',
            options: { sourceMap: true },
        },
        {
            loader: 'sass-loader',
            options: {
                sassOptions: {
                    style: 'expanded',
                    quietDeps: true,
                    silenceDeprecations: ['color-functions', 'global-builtin', 'import'],
                    includePaths: [path.resolve(__dirname, '../node_modules/'), path.resolve(__dirname, '../src/web/')],
                },
                sourceMap: true,
            },
        },
    ],
});

export default {
    plugins: [
        new rspack.CircularDependencyRspackPlugin({
            exclude: /node_modules/,
            failOnError: true,
            allowAsyncCycles: false,
            cwd: process.cwd(),
        }),
    ],
    output: {
        path: path.resolve(__dirname, '../dist'),
        publicPath: 'auto',
        chunkFilename: '[name].js',
    },
    devtool: 'source-map',
    module: {
        rules: [
            {
                test: /LC_MESSAGES[\\/]converse.po$/,
                type: 'json',
                use: [
                    {
                        loader: 'po-loader',
                        options: {
                            'format': 'jed',
                            'domain': 'converse',
                        },
                    },
                ],
            },
            {
                test: /webfonts[\\/].*\.(woff(2)?|ttf|eot|truetype|svg)(\?v=\d+\.\d+\.\d+)?$/,
                type: 'asset/resource',
                generator: {
                    filename: '[name][ext]',
                    publicPath: 'webfonts/',
                    outputPath: 'webfonts/',
                },
            },
        ],
    },
    resolve: {
        extensions: ['.js'],
        modules: ['node_modules', path.resolve(__dirname, '../src/web')],
        alias: {
            'IPv6': path.resolve(__dirname, '../node_modules/urijs/src/IPv6'),
            'SecondLevelDomains': path.resolve(__dirname, '../node_modules/urijs/src/SecondLevelDomains'),
            'punycode': path.resolve(__dirname, '../node_modules/urijs/src/punycode'),
        },
    },
    watchOptions: {
        ignored: [
            path.posix.resolve(__dirname, '../node_modules'),
            path.posix.resolve(__dirname, '../3rdparty'),
            path.posix.resolve(__dirname, '../dist'),
        ],
    },
};
