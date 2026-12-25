/**
 * A conversation as a Markdown document, for `export`.
 *
 * Everything other people wrote is kept from passing for the document's own
 * structure: a body is inside a block quote, which its text can't close, and
 * outside code, what would be Markdown or HTML in it is escaped, so that it
 * shows as it was sent.
 * @module @converse/cli/markdown
 */
import { escapeInvisible, formatTime, INVISIBLE_IN_TEXT, quote } from './format.js';

/** A line that opens a code block, with the language, if it names one. */
const FENCE = /^ {0,3}(`{3,})([^`]*)$/;

/**
 * Code within a line, and links, which Markdown shows as they are. Code only
 * counts after a space, as many renderers take a backtick that follows
 * "www.example.org" for a part of that link.
 */
const VERBATIM = /(?<code>(?=`)(?<=(?:^|\s)["'(]*)`[^`]+`(?!`))|https?:\/\/[^\s<>`|\\]+/giu;

/**
 * What means something to Markdown within a line. An underscore inside a word
 * doesn't. "$" and "%%" start maths and comments in some notes apps.
 */
const SPECIAL = /[\\`*[\]<>&|~$]|%(?=%)|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;

/**
 * @param {import('@converse/daemon/types').MessageList} list - The messages, and whether any may be missing
 * @param {Object} options
 * @param {string} [options.since] - ISO 8601: the start of the period asked for
 * @param {Date} [options.now] - When the messages were read
 */
export function formatExport({ conversation, messages, missing }, { since, now = new Date() } = {}) {
    const start = since ?? messages[0]?.time;
    const title = conversation.name ? inline(conversation.name) : inline(conversation.jid);
    const until = formatTime(now);
    const header = [
        `# ${title}`,
        [
            `- JID: ${inline(conversation.jid)}`,
            `- Period: ${start ? `${formatTime(new Date(start))} to ${until}` : `up to ${until}`}`,
            `- Messages: ${messages.length}`,
        ].join('\n'),
        missing &&
            '**This export is incomplete.** Messages from this period may be missing, as the ' +
                "server's archive couldn't be read in full.",
    ];
    const by_id = new Map(messages.map((m) => [m.id, m]));
    return [...header, ...messages.map((m) => formatEntry(m, by_id))].filter(Boolean).join('\n\n') + '\n';
}

/**
 * @param {import('@converse/daemon/types').MessageDTO} message
 * @param {Map<string, import('@converse/daemon/types').MessageDTO>} by_id - Every message in the export
 */
function formatEntry(message, by_id) {
    const { body, encryption, reactions } = message;
    const undecryptable = encryption?.status === 'undecryptable';
    const target = message.reply_to && by_id.get(message.reply_to);
    const notes = [
        target && `Reply to ${sender(target)}, ${formatTime(new Date(target.time))}`,
        message.reply_to && !target && `Reply to a message that isn't in this export: ${quoted(message.reply_to)}`,
        message.edited && `Edited ${formatTime(new Date(message.edited))}`,
        message.retracted && `Retracted ${formatTime(new Date(message.retracted))}`,
        undecryptable && `Could not be decrypted: ${quoted(encryption.error ?? 'no reason given')}`,
        message.status === 'failed' && `Not sent: ${quoted(message.error_code ?? 'no reason given')}`,
        message.status === 'pending' && 'Not sent yet',
    ].filter(Boolean);
    const reacted = Object.entries(reactions ?? {}).map(
        ([emoji, reactors]) =>
            `- ${quoted(emoji)} from ${reactors.map((r) => quoted(nameOf(r, message.conversation))).join(', ')}`,
    );
    return [
        // The name comes last, so that nothing in it can pass for another part of the heading.
        `### ${formatTime(new Date(message.time))} ${inline(message.nick ?? message.from)}`,
        notes.map((note) => `- ${note}`).join('\n'),
        body !== null && blockQuote(body),
        reacted.length && `Reactions:\n\n${reacted.join('\n')}`,
    ]
        .filter(Boolean)
        .join('\n\n');
}

/**
 * @param {import('@converse/daemon/types').MessageDTO} message
 */
const sender = ({ nick, from }) => quoted(nick ?? from);

/**
 * Someone who reacted: in a room by their nickname, if the room's occupant JID has it.
 * @param {string} reactor
 * @param {string} conversation
 */
function nameOf(reactor, conversation) {
    return reactor.startsWith(`${conversation}/`) ? reactor.slice(conversation.length + 1) : reactor;
}

/**
 * Text someone else chose, within a line of ours: its quotes show where it ends.
 * @param {string} text
 */
const quoted = (text) => escapeLine(quote(text));

/**
 * Text someone else chose, as the rest of a line of ours.
 * @param {string} text
 */
const inline = (text) => escapeLine(escapeInvisible(text), (t) => escape(t).replaceAll('#', '\\#'));

/**
 * Outside code and links. "<" becomes an entity, as many renderers take a
 * backslash after "www.example.org" for a part of that link, which would leave
 * the "<" to start HTML.
 * @param {string} text
 */
const escape = (text) => text.replace(SPECIAL, (c) => (c === '<' ? '&lt;' : `\\${c}`));

/**
 * A link without the punctuation or styling of the sentence around it, and
 * without a bracket that was opened before it.
 * @param {string} url
 */
function trimLink(url) {
    const count = (char) => url.split(char).length - 1;
    // How many closing brackets of each kind have no opening one
    const unmatched = { ')': count(')') - count('('), ']': count(']') - count('[') };
    let end = url.length;
    for (; ; end--) {
        const last = url[end - 1];
        if (unmatched[last] > 0) unmatched[last]--;
        else if (!/[.,:;!?'"*_~]/.test(last)) return url.slice(0, end);
    }
}

/**
 * Text that shows as it is, though Markdown is made of it.
 * @param {string} text - One line
 * @param {(text: string) => string} [escapeText] - For what's outside code and links
 */
function escapeLine(text, escapeText = escape) {
    let escaped = '';
    let end = 0;
    for (const { 0: match, index, groups } of text.matchAll(VERBATIM)) {
        const verbatim = groups.code ?? trimLink(match);
        // The brackets say where a link ends. Without them, renderers differ on that.
        escaped += escapeText(text.slice(end, index)) + (groups.code ? verbatim : `<${verbatim}>`);
        end = index + verbatim.length;
    }
    return escaped + escapeText(text.slice(end));
}

/**
 * A line of a body, as text: not a heading, a list, a rule, or indented code.
 * @param {string} line
 */
function textLine(line) {
    const [, indent, text] = line.match(/^([ \t]*)(.*)$/su);
    const escaped = escapeLine(text)
        .replace(/^[#+=-]/, '\\$&')
        .replace(/^(\d+)([.)])/, '$1\\$2');
    // Markdown drops ordinary spaces that start a line.
    return indent.replaceAll('\t', '    ').replaceAll(' ', '\u00a0') + escaped;
}

/**
 * A body as a block quote, with its lines as they were, and its code blocks
 * as code blocks.
 * @param {string} body
 */
function blockQuote(body) {
    const lines = escapeInvisible(body.replace(/\r\n?/g, '\n'), INVISIBLE_IN_TEXT).split('\n');
    const quote_lines = [];
    for (let i = 0; i < lines.length; i++) {
        const [, fence, language] = lines[i].match(FENCE) ?? [];
        if (!fence) {
            // A backslash at the end keeps the line break, which Markdown takes for a space.
            const breaks = lines[i].trim() && lines[i + 1]?.trim() && !FENCE.test(lines[i + 1]);
            quote_lines.push(lines[i].trim() ? textLine(lines[i]) + (breaks ? '\\' : '') : '');
            continue;
        }
        let end = i + 1;
        while (end < lines.length && !(/^\s*`+\s*$/.test(lines[end]) && lines[end].trim().length >= fence.length))
            end++;
        const code = lines.slice(i + 1, end);
        // Longer than any backticks in the code, so that none of them closes it.
        const runs = code.join('\n').match(/`+/g) ?? [];
        const longest = runs.reduce((max, run) => Math.max(max, run.length), 2);
        const own_fence = '`'.repeat(longest + 1);
        quote_lines.push(own_fence + (language.trim().match(/^[\w+#.-]{1,30}$/)?.[0] ?? ''));
        // One by one, as a call can't take as many arguments as a message can have lines.
        for (const line of code) quote_lines.push(line);
        quote_lines.push(own_fence);
        i = end;
    }
    return quote_lines.map((line) => (line ? `> ${line}` : '>')).join('\n');
}
