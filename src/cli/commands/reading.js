/**
 * Reading: conversations, the inbox, a conversation's history, search and waiting for a message.
 * @module @converse/cli/commands/reading
 */
import fs from 'node:fs/promises';
import { connect } from '@converse/daemon/client';
import { ERRORS, RPCError } from '@converse/daemon/protocol';
import { accessFor, parseLimit, request, takeOne, UsageError } from '../context.js';
import { EXIT } from '../exit-codes.js';
import { escapeInvisible, formatConversation, formatEvent, formatJSON, formatMessage, parseSince } from '../format.js';
import { formatExport } from '../markdown.js';
import { flag, option } from '../options.js';
import { stream } from '../stream.js';
import { FULL, LOOKUP_EXITS, TARGET } from './shared.js';

const FROM = option(
    'from',
    '<contact>',
    "Only messages from this contact. In a room, only where the room shows the sender's JID",
);
/** The longest a timer can wait, in milliseconds. */
const MAX_TIMEOUT = 2 ** 31 - 1;

/** How many messages `export` asks for at a time. */
const EXPORT_PAGE = 500;
/** How many pages in a row without a message `export` reads before it gives up on the archive. */
const MAX_EMPTY_PAGES = 100;

const SINCE = option(
    'since',
    '<time>',
    'Only messages since an ISO 8601 time, or since a duration ago such as 30m, 2h or 7d',
);
const CONVERSATION = option('conversation', '<contact|room>', 'Only messages in this conversation or room');
const MENTION_DESCRIPTION =
    "Only messages that name you, as a whole word: your nickname in a room, else your JID's name";
const MENTION = flag('mention', MENTION_DESCRIPTION);

/** What `wait` can wait for, and what to call it when none came. */
const WAIT_TYPES = {
    message: 'message',
    presence: 'presence change',
    request: 'subscription request',
    invitation: 'room invitation',
};

/** @type {Record<string, import('../types').Command>} */
export const READING_COMMANDS = {
    conversations: {
        summary: 'List your conversations, with what is unread for you',
        description:
            'List your 1:1 chats and rooms, most recent first. Each line shows the JID, the name if ' +
            'there is one (quoted, as someone else chose it), how many messages are unread for this ' +
            "consumer, and when the conversation was last active. Unread counts are this consumer's " +
            'own: reading them here changes nothing in your other clients.',
        examples: ['converse conversations'],
        async run(ctx) {
            const { options, out, err } = ctx;
            /** @type {{ conversations: import('@converse/daemon/types').ConversationSummary[] }} */
            const { conversations } = await request(ctx, 'conversations.list');
            if (options.json) {
                conversations.forEach((c) => out(formatJSON(c)));
            } else if (conversations.length) {
                const now = new Date();
                conversations.forEach((c) => out(formatConversation(c, { now })));
            } else {
                err('No conversations.\n');
            }
            return EXIT.OK;
        },
    },
    inbox: {
        summary: "Show the incoming messages you haven't seen yet, and mark them seen",
        description:
            "Show the incoming messages this consumer hasn't seen yet, grouped by conversation " +
            'under a "== <jid> (<n> new)" line, and mark them seen, so the next inbox shows only ' +
            "what arrived after. Messages you sent aren't shown. Your read state in other clients " +
            'is unchanged.\n\n' +
            'Start here to catch up. For the context around a new message, use read on its conversation.\n\n' +
            'A consumer starts counting when the daemon first sees it: messages from before its first ' +
            'command are history, which inbox and the unread counts leave out. On a first run, look ' +
            'at conversations and read the recent ones.',
        options: [FULL],
        examples: ['converse inbox'],
        async run(ctx) {
            const { options, out, err } = ctx;
            /** @type {import('@converse/daemon/types').Inbox} */
            const { conversations } = await request(ctx, 'inbox.read');
            if (options.json) {
                conversations.forEach((group) => out(formatJSON(group)));
            } else if (conversations.length) {
                const now = new Date();
                for (const { conversation, messages } of conversations) {
                    out(`== ${conversation.jid} (${messages.length} new)\n`);
                    messages.forEach((m) => out(formatMessage(m, { full: options.full, now })));
                }
            } else {
                err('No new messages.\n');
            }
            return EXIT.OK;
        },
    },
    read: {
        summary: 'Show the recent messages of a conversation',
        description:
            'Show the recent messages of a conversation, oldest first, yours included. Nothing is ' +
            'marked as seen. Messages not held locally are fetched from the server archive.',
        args: [TARGET],
        options: [
            option('limit', '<n>', 'At most this many (default 20)'),
            option(
                'before',
                '<id>',
                'Only messages older than this one. To page back, pass the oldest id the previous read showed',
            ),
            SINCE,
            FULL,
        ],
        exits: LOOKUP_EXITS,
        examples: [
            'converse read "Juliet Capulet" --since 2h',
            'converse read juliet@capulet.lit --before 01a183d1-2cc2-74f2-8de3-fd8a38834143',
        ],
        async run(ctx) {
            const { options, out, err } = ctx;
            const conversation = takeOne(ctx, 'JID to read');
            const limit = parseLimit(options.limit);
            const since = sinceOf(options);
            /** @type {import('@converse/daemon/types').MessageList} */
            const { messages } = await request(ctx, 'messages.list', {
                conversation,
                limit,
                before: options.before,
                since,
            });

            if (options.json) {
                messages.forEach((m) => out(formatJSON(m)));
            } else if (messages.length) {
                const now = new Date();
                messages.forEach((m) => out(formatMessage(m, { full: options.full, now })));
            } else {
                err('No messages.\n');
            }
            return EXIT.OK;
        },
    },
    export: {
        summary: "Save a conversation's whole history as Markdown",
        description:
            'Write the whole history of a room, or of a chat, as a Markdown document, oldest message ' +
            "first: each message's time, sender and full text, with replies, edits, reactions and " +
            'retractions. Nothing is marked as seen. Messages not held locally are fetched from the ' +
            'server archive, which can take a while for a long history.\n\n' +
            "If the archive can't be read in full, what could be read is still written. The document " +
            'and stderr then say that it is incomplete, and the exit code is 13. A room without an ' +
            'archive always ends that way, as nothing says what it had before.\n\n' +
            'What other people wrote is quoted, and Markdown in it is escaped except for code, so ' +
            "that it can't pass for the document's own headings. With --json, the messages are " +
            'written as read --json prints them, one per line.',
        args: [TARGET],
        options: [
            SINCE,
            option('output', '<file>', 'Write to this file, not to stdout. One that exists is left alone'),
            flag('force', 'Overwrite the --output file if it exists'),
        ],
        exits: [...LOOKUP_EXITS, EXIT.INCOMPLETE],
        examples: [
            'converse export lobby@conference.example.org --output lobby.md',
            'converse export lobby@conference.example.org --since 7d',
        ],
        async run(ctx) {
            const { options, out, err, env } = ctx;
            const conversation = takeOne(ctx, 'JID to export');
            const since = sinceOf(options);
            const { output, force } = options;
            if (force && output === undefined) throw new UsageError('--force is for a file given with --output.');

            const exists = () => new UsageError(`${output} exists already. Use --force to overwrite it.`);
            // Reading can take long, so look before it, not only when writing.
            const found = output !== undefined && !force && (await fs.stat(output).catch(() => null));
            if (found) throw exists();

            const client = await connect({ env, access: accessFor(env) });
            let history;
            try {
                history = await readHistory(client, conversation, since);
            } finally {
                client.close();
            }
            const { messages, missing } = history;
            const text = options.json ? messages.map(formatJSON).join('') : formatExport(history, { since });
            if (output === undefined) {
                out(text);
            } else {
                try {
                    await fs.writeFile(output, text, { flag: force ? 'w' : 'wx' });
                } catch (e) {
                    throw /** @type {NodeJS.ErrnoException} */ (e).code === 'EEXIST' ? exists() : e;
                }
            }
            if (missing) {
                err(
                    'converse: this export is incomplete: messages may be missing, as the archive of ' +
                        `${history.conversation.jid} couldn't be read in full, or there is none.` +
                        `${history.failure ? ` ${escapeInvisible(history.failure.message)}` : ''}\n`,
                );
                return EXIT.INCOMPLETE;
            }
            return EXIT.OK;
        },
    },
    search: {
        summary: 'Find messages by their text',
        description:
            "Find messages whose text has every word of <query>, ignoring case and accents. The server's " +
            'own full-text search of its archive is used where it offers one (XEP-0431), else the ' +
            'messages held locally. The first line says which was searched. Matches are oldest first, ' +
            'in the same format as read, each with the conversation it is in. With --json, one object ' +
            'holds the method and the messages.',
        args: [['<query>', 'The words to look for']],
        options: [
            option('conversation', '<contact|room>', 'Only in this conversation'),
            option('limit', '<n>', 'At most this many, the newest (default 20)'),
            FULL,
        ],
        exits: LOOKUP_EXITS,
        examples: ['converse search balcony --conversation "Juliet Capulet"'],
        async run(ctx) {
            const { args, options, out, err } = ctx;
            if (args.length === 0) throw new UsageError('Expected what to search for.');
            /** @type {import('@converse/daemon/types').SearchResult} */
            const result = await request(ctx, 'messages.search', {
                query: args.join(' '),
                conversation: options.conversation,
                limit: parseLimit(options.limit),
            });
            if (options.json) {
                out(formatJSON(result));
                return EXIT.OK;
            }
            out(SEARCHED[result.method] + '\n');
            if (result.messages.length) {
                const now = new Date();
                result.messages.forEach((m) => out(formatMessage(m, { full: options.full, now, conversation: true })));
            } else {
                err('No messages match.\n');
            }
            return EXIT.OK;
        },
    },
    wait: {
        summary: 'Wait for the next incoming message, or other event, that matches, and print it',
        description:
            'Wait for the next incoming message that matches, print it and exit. Messages in the ' +
            'rooms you have joined count too. Only messages that arrive after wait starts are ' +
            'considered: use read or inbox for earlier ones. The message is printed as read prints ' +
            'one. If none arrives in time, nothing is printed on stdout and the exit code is 2. A ' +
            "message wait printed isn't marked seen, so a later inbox shows it again.\n\n" +
            'To wait for the answer to a send, start wait before the send, in the background, so ' +
            'that an answer quicker than the next command is not missed.\n\n' +
            "With --type presence, wait for a contact's availability to change, to online, chat, away, xa, " +
            'dnd or offline. As with messages, only what happens after wait starts counts, so a contact who ' +
            'is online already is no match. See contacts for how they are now.\n\n' +
            'With --type request, wait for someone to ask to see your presence. A request that is accepted ' +
            'at once, because you asked them first, is no match. Nor is one the daemon declines by itself, ' +
            'as it does with strangers in "bot" mode.\n\n' +
            'With --type invitation, wait for someone to invite you to a room, directly or through the ' +
            'room. Through a room, the room says who invited you, and --from matches only if it shows ' +
            'their JID.\n\n' +
            'Waiting accepts and declines nothing. With --json, these three are printed as one event, such ' +
            'as {"type": "presence", "presence": {"from": ..., "presence": ..., "previous": ...}}. The text ' +
            "sent with a request or an invitation may be a stranger's, so only full access is shown it.",
        options: [
            option('type', '<type>', `What to wait for: ${Object.keys(WAIT_TYPES).join(', ')} (default message)`),
            option(
                'from',
                '<contact>',
                "Only from this contact. For a message in a room, only where the room shows the sender's JID",
            ),
            option(
                'conversation',
                '<contact|room>',
                'Only messages in this conversation or room. Not with another --type',
            ),
            flag('mention', `${MENTION_DESCRIPTION}. Not with another --type`),
            option('timeout', '<s>', 'Give up after this many seconds (default 60)'),
            FULL,
        ],
        exits: [EXIT.TIMEOUT, ...LOOKUP_EXITS],
        examples: [
            'converse wait --from juliet@capulet.lit --timeout 300',
            'converse wait --type presence --from juliet@capulet.lit',
            'converse wait --from juliet@capulet.lit > answer.txt & converse send juliet@capulet.lit "Ready?"; wait $!',
        ],
        async run(ctx) {
            const { options, out, err, env } = ctx;
            let seconds = 60;
            if (options.timeout !== undefined) {
                seconds = Number(options.timeout);
                if (!(seconds > 0)) throw new UsageError(`--timeout "${options.timeout}" isn't a number of seconds.`);
            }
            const type = options.type ?? 'message';
            if (!Object.hasOwn(WAIT_TYPES, type)) {
                throw new UsageError(`--type must be one of: ${Object.keys(WAIT_TYPES).join(', ')}.`);
            }
            const { from, conversation, mention } = options;
            const for_messages = type === 'message';
            if (!for_messages && (conversation !== undefined || mention)) {
                throw new UsageError(`--conversation and --mention only filter messages, not --type ${type}.`);
            }
            const filter = for_messages
                ? { from, conversation, mention: !!mention, direction: 'incoming' }
                : { type, from };

            const client = await connect({ env, access: accessFor(env) });
            let event;
            try {
                event = await waitForEvent(client, filter, seconds);
            } finally {
                client.close();
            }
            if (!event) {
                const filters = for_messages ? '--from, --conversation and --mention filters' : '--from filter';
                err(
                    `No matching ${WAIT_TYPES[type]} within ${seconds}s. Check the ${filters}, ` +
                        'or wait longer with --timeout.\n',
                );
                return EXIT.TIMEOUT;
            }
            if (event.type !== 'message') {
                out(formatEvent(event, { json: options.json, full: options.full }));
            } else if (options.json) {
                out(formatJSON(event.message));
            } else {
                out(formatMessage(event.message, { full: options.full }));
            }
            return EXIT.OK;
        },
    },
    watch: {
        summary: 'Print each incoming message as it arrives, until stopped',
        description:
            'Stay connected and print each incoming message that matches as it arrives, one line ' +
            'each, until stopped with Ctrl-C (exit 0) or the daemon goes away (exit 7). Messages in ' +
            'the rooms you have joined count too. Each line is the JID of the conversation, then the ' +
            'message as inbox prints it. With --json, each line is one event: {"type": "message", ' +
            '"message": {...}}, and an error goes to stderr alone. A one-line notice on stderr says ' +
            'what is watched.\n\n' +
            "A message watch printed isn't marked seen, so a later inbox shows it again. With " +
            '--inbox, watch first prints what inbox would, then streams, and marks each message it ' +
            'prints seen: started again after it stopped with Ctrl-C, or as the daemon went away, it ' +
            'carries on where it stopped, repeating and missing nothing, and inbox shows none of it ' +
            'again. A message is marked seen as the daemon sends it, though, so if watch is killed, or ' +
            'what reads its output stops early (as head does), what it was sent but had not printed ' +
            'yet is lost. Use it for a watch that runs for long.\n\n' +
            'Made for a harness that wakes an agent on each line a background command prints. For ' +
            'one answer, use wait instead.',
        options: [
            FROM,
            CONVERSATION,
            MENTION,
            flag(
                'inbox',
                "First print the messages you haven't seen, as inbox does, and mark each message printed " +
                    'seen. Not with --from or --mention, which would mark what they leave out seen too',
            ),
            option(
                'batch',
                '<s>',
                'Print what arrives within this many seconds of a first message together, in one write',
            ),
            flag(
                'drafts',
                'Also print each draft as it is queued, sent or rejected, where drafts list is allowed. ' +
                    'Of the filters, only --conversation applies to them',
            ),
            FULL,
        ],
        exits: LOOKUP_EXITS,
        examples: [
            'converse watch --inbox',
            'converse watch --conversation lobby@conference.example.org --mention --batch 10',
            "converse watch --json | jq -r '.message.body'",
        ],
        streams: true,
        async run(ctx) {
            const { options, err, env } = ctx;
            let batch = 0;
            if (options.batch !== undefined) {
                batch = Number(options.batch);
                // Above what a timer can wait, Node waits 1 ms instead.
                if (!(batch > 0 && batch * 1000 <= MAX_TIMEOUT)) {
                    throw new UsageError(`--batch "${options.batch}" isn't a number of seconds, up to 24 days.`);
                }
            }
            if (options.inbox && (options.from !== undefined || options.mention)) {
                throw new UsageError(
                    "--inbox can't be used with --from or --mention: the messages they leave out would be " +
                        'marked seen too.',
                );
            }
            const format = (event) => formatEvent(event, { json: options.json, full: options.full });

            const client = await connect({ env, access: accessFor(env) });
            /** @type {number[]} */
            let subscriptions = [];
            try {
                await stream(client, {
                    async subscribe() {
                        const watching = await subscribeWatch(client, options);
                        subscriptions = watching.subscriptions;
                        err(watchNotice(options));
                        return watching.caught_up.map(format).join('');
                    },
                    unsubscribe: () =>
                        Promise.all(
                            subscriptions.map((subscription) => client.request('events.unsubscribe', { subscription })),
                        ),
                    format,
                    write: ctx.out,
                    batch,
                    signal: ctx.stopSignal?.(),
                });
            } finally {
                client.close();
            }
            return EXIT.OK;
        },
    },
};

/**
 * @param {import('../types').Options} options
 * @returns {string|undefined} The value of --since, as an ISO 8601 time
 */
function sinceOf({ since }) {
    try {
        return since === undefined ? undefined : parseSince(since);
    } catch (e) {
        throw new UsageError(/** @type {Error} */ (e).message);
    }
}

/**
 * Every message of a conversation, back to `since` if given, read page by
 * page from the newest.
 * @param {import('@converse/daemon/client').Client} client
 * @param {string} conversation
 * @param {string} [since]
 * @returns {Promise<import('@converse/daemon/types').MessageList & { failure?: Error }>} `missing` if
 *  any page has messages missing, or couldn't be read, with the `failure` that kept it from being read
 */
async function readHistory(client, conversation, since) {
    /** @type {import('@converse/daemon/types').MessageList} */
    let page;
    /** @type {import('@converse/daemon/types').MessageDTO[][]} */
    const pages = [];
    let before;
    let missing = false;
    const result = () => ({ ...page, messages: pages.toReversed().flat(), missing });

    for (let empty_pages = 0; empty_pages < MAX_EMPTY_PAGES;) {
        try {
            page = await client.request('messages.list', { conversation, limit: EXPORT_PAGE, before, since });
        } catch (e) {
            if (!page) throw e;
            // Keep what was read, which can have taken long.
            missing = true;
            return { ...result(), failure: /** @type {Error} */ (e) };
        }
        if (typeof page.missing !== 'boolean') {
            throw new RPCError(
                ERRORS.METHOD_NOT_FOUND,
                "The daemon running is older than this CLI, and can't tell whether an export is complete. " +
                    'Restart it with "daemon.stop", and run export again.',
                { see: ['daemon.stop'] },
            );
        }
        const { messages, more } = page;
        missing ||= page.missing;
        if (!more) {
            pages.push(messages);
            return result();
        }
        if (!messages.length) {
            // All reactions and the like, with messages before them. Asked again, the daemon gets further.
            empty_pages++;
            continue;
        }
        empty_pages = 0;
        // The next page ends before the oldest message that has an id to name it by. Any
        // older ones without come again with that page, so they're left out of this one.
        const oldest = messages.findIndex(({ id }) => id);
        pages.push(messages.slice(Math.max(oldest, 0)));
        if (oldest === -1) break;

        before = messages[oldest].id;
    }
    missing = true;
    return result();
}

/**
 * Makes the subscriptions `watch` prints the events of.
 * @param {import('@converse/daemon/client').Client} client
 * @param {import('../types').Options} options
 * @returns {Promise<{ subscriptions: number[], caught_up: import('@converse/daemon/types').Event[] }>}
 *  The subscriptions made, and with --inbox, the unseen messages, to print before what's live
 */
async function subscribeWatch(client, { from, conversation, mention, drafts, inbox }) {
    const subscriptions = [];
    // First, as it may be refused: after the inbox's, that would lose its catch-up, marked seen.
    if (drafts) {
        // Drafts are ours, so whom they're from, and whether they name us, says nothing.
        const { subscription } = await client.request('events.subscribe', { type: 'draft', conversation });
        subscriptions.push(subscription);
    }
    if (!inbox) {
        const filter = { from, conversation, mention: !!mention, direction: 'incoming' };
        const { subscription } = await client.request('events.subscribe', filter);
        return { subscriptions: [...subscriptions, subscription], caught_up: [] };
    }
    const { subscription, conversations } = await subscribeInbox(client, conversation);
    const caught_up = conversations
        .flatMap(({ messages }) => messages)
        .map((message) => ({ subscription, type: /** @type {const} */ ('message'), message }));
    return { subscriptions: [...subscriptions, subscription], caught_up };
}

/**
 * The notice on stderr that says what `watch` is watching.
 * @param {import('../types').Options} options
 */
function watchNotice({ from, conversation, mention, drafts, inbox }) {
    const what = [
        'incoming messages',
        from && `from ${from}`,
        conversation && `in ${conversation}`,
        mention && 'that mention you',
        drafts && (conversation ? 'and drafts to it' : 'and drafts'),
    ].filter(Boolean);
    const seen = inbox ? 'Each message printed is marked seen' : 'Nothing is marked seen';
    return `Watching for ${what.join(' ')}. ${seen}. Stop with Ctrl-C.\n`;
}

/**
 * Subscribes to this consumer's inbox, which a daemon from before `watch`
 * doesn't offer.
 * @param {import('@converse/daemon/client').Client} client
 * @param {string} [conversation]
 * @returns {Promise<import('@converse/daemon/types').InboxSubscription>}
 */
async function subscribeInbox(client, conversation) {
    try {
        return await client.request('inbox.subscribe', { conversation });
    } catch (e) {
        if (/** @type {import('@converse/daemon/protocol').RPCError} */ (e).code !== ERRORS.METHOD_NOT_FOUND) throw e;

        throw new RPCError(
            /** @type {import('@converse/daemon/protocol').RPCError} */ (e).code,
            "The daemon running is older than this CLI, and can't mark what watch prints seen, " +
                'as --inbox needs. Restart it with "daemon.stop", and run watch again.',
            { see: ['daemon.stop'] },
        );
    }
}

/** What `search` says it searched, as the first line of its output. */
const SEARCHED = {
    server: "Searched the server's archive, with its full-text search (XEP-0431).",
    local: "Searched the messages held locally, as the server's full-text search wasn't available.",
};

/**
 * Subscribes for the first event that matches, and resolves with
 * it, or with null once `seconds` have passed.
 * @param {import('@converse/daemon/client').Client} client
 * @param {Record<string, any>} filter - The subscription's filter, as `events.subscribe` takes it
 * @param {number} seconds
 * @returns {Promise<import('@converse/daemon/types').Event|null>}
 */
async function waitForEvent(client, filter, seconds) {
    const { promise, resolve, reject } = Promise.withResolvers();
    const timer = setTimeout(() => resolve(null), seconds * 1000);
    // The subscription is this connection's only one, so its events are ours.
    client.onEvent(resolve);
    client.closed.catch(reject);
    try {
        await client.request('events.subscribe', { ...filter, once: true });
        return await promise;
    } finally {
        clearTimeout(timer);
    }
}
