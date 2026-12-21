/**
 * Invites to register an account on the server.
 * @module @converse/cli/commands/invites
 */
import { request, UsageError } from '../context.js';
import { EXIT } from '../exit-codes.js';
import { escapeInvisible, formatJSON } from '../format.js';

/** @type {Record<string, import('../types').Command>} */
export const INVITES_COMMANDS = {
    'invites create': {
        summary: 'Create an invite to register an account (full access)',
        description:
            "Ask your account's server for an invite to register an account on it (XEP-0401), and print its " +
            'token and URI, with its landing page and when it expires if the server gives them. The token is ' +
            'what accounts register takes with --token.\n\n' +
            'Given a username, the invite is for that account. Without one, whoever uses the invite picks a ' +
            "username. Some servers don't reserve the username: stderr then says so, and the JSON's " +
            '"jid" is null.\n\n' +
            'Needs full access, and a server that lets your account create invites. If it refuses, stderr ' +
            'gives its reason and the error condition.',
        args: [['[username]', 'The part of the new JID before the "@"']],
        exits: [EXIT.FORBIDDEN],
        examples: ['converse invites create juliet', 'converse invites create juliet --json | jq -r .token'],
        async run(ctx) {
            const { args, options, out, err } = ctx;
            if (args.length > 1) throw new UsageError('Expected at most one username.');

            const [username] = args;
            /** @type {import('@converse/headless').Invite} */
            const invite = await request(ctx, 'invites.create', { username }, { access: 'full' });
            if (options.json) {
                out(formatJSON(invite));
            } else {
                // The server chose these: none may print a line that passes as another.
                const { token, uri, landing_url, expires } = invite;
                Object.entries({ 'Token': token, 'URI': uri, 'Landing page': landing_url, 'Expires': expires })
                    .filter(([, value]) => value)
                    .forEach(([name, value]) => out(`${name}: ${escapeInvisible(value)}\n`));
            }
            if (username && !invite.jid) {
                err(`converse: warning: the server didn't reserve "${username}": the invite works for any username.\n`);
            }
            return EXIT.OK;
        },
    },
};
