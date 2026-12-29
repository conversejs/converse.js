/**
 * converse's text output, made for an LLM to read: one line per message,
 * cheap in tokens, and unambiguous about where untrusted content starts and
 * ends.
 */

/**
 * How many characters of a body are shown before it's truncated.
 */
export const MAX_BODY_LENGTH = 280;

/**
 * Control and invisible format characters: escape sequences, bidi overrides,
 * zero width and tag characters. Printed as they are, they can move the
 * cursor, hide text, or reorder what is printed around them. The zero width
 * joiner is left alone, as emoji sequences are made with it.
 */
const INVISIBLE = /(?!\u200d)[\p{Cc}\p{Cf}]/gu;

/** The same, but keeping the newlines and tabs that lay out text over several lines. */
export const INVISIBLE_IN_TEXT = /(?![\n\t\u200d])[\p{Cc}\p{Cf}]/gu;

/**
 * Text someone else chose, with its control and invisible characters shown
 * as JSON escapes, so that a quoted string stays one a JSON parser reads back
 * as the text that was sent.
 * @param {string} text
 * @param {RegExp} [pattern]
 */
export function escapeInvisible(text, pattern = INVISIBLE) {
    return text.replace(pattern, (c) =>
        [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, '0')}`).join(''),
    );
}

/**
 * Text someone else chose, as a JSON string.
 * @param {string} text
 */
export function quote(text) {
    return escapeInvisible(JSON.stringify(text));
}

/**
 * A field someone else chose that's normally one plain word, such as a message
 * id or an occupant's JID: shown as it is, or as a JSON string if it has
 * whitespace, quotes or brackets, so that it can't pass as other fields of
 * the line around it.
 * @param {string} text
 */
export function token(text) {
    return /^[^\s"[\]]+$/u.test(text) ? text : JSON.stringify(text);
}

/**
 * A value as one line of JSON, for --json. A script reads the same value
 * back, but a terminal that shows the line can't be driven by it.
 * @param {unknown} value
 */
export function formatJSON(value) {
    return escapeInvisible(JSON.stringify(value)) + '\n';
}

/**
 * One message, on one line: id, time (ISO and relative), sender, body.
 *
 * The body is printed as a JSON string. Its quotes mark exactly where text
 * someone else wrote begins and ends, and escaping its newlines means a
 * message can't print lines that pass as more messages or as CLI output.
 * @param {import('@converse/daemon/types').MessageDTO} message
 * @param {Object} options
 * @param {boolean} [options.full] - Don't truncate the body.
 * @param {Date} [options.now]
 * @param {boolean} [options.conversation] - Name the conversation the message is in, as a search does.
 */
export function formatMessage(message, { full = false, now = new Date(), conversation = false } = {}) {
    const time = new Date(message.time);
    const notes = [
        message.encryption?.status === 'decrypted' && 'encrypted',
        message.encryption?.status === 'undecryptable' &&
            `could not be decrypted: ${message.encryption.error ?? 'no reason given'}`,
        message.status === 'failed' && `send failed: ${message.error_code ?? 'no reason given'}`,
        message.status === 'pending' && 'not sent yet',
        // Only a room's messages have a nickname, and a room echoes each one it passes on.
        message.status === 'sent' && message.nick !== null && !message.delivered && 'not confirmed by the room',
        message.reply_to && `reply to ${token(message.reply_to)}`,
        message.edited && 'edited',
        message.retracted && 'retracted',
        Object.keys(message.reactions ?? {}).length &&
            'reactions: ' +
                Object.entries(message.reactions)
                    .map(([emoji, reactors]) => `${token(emoji)} ${reactors.length}`)
                    .join(', '),
    ]
        .filter(Boolean)
        .map((note) => `[${note}]  `)
        .join('');
    const place = conversation ? `in ${token(message.conversation)}  ` : '';
    // Besides the body, the sender chose the ids (where the server added
    // none), the nickname in `from`, and the emojis, so none of them may
    // break the line, or pass as another of its fields, either.
    return (
        escapeInvisible(
            `${token(message.id)}  ${formatTime(time)} (${formatAgo(time, now)})  ${place}` +
                `${token(message.from)}  ${notes}${formatBody(message.body, { full })}`,
        ) + '\n'
    );
}

/**
 * One event of a stream, as `watch` prints it. A message is printed as
 * `inbox` prints one, after the JID of its conversation, since a stream isn't
 * grouped under headers. A draft is printed as `drafts list` prints one,
 * after what became of it. With `json`, the event's own fields, as one line:
 * the subscription it came from means nothing outside the connection.
 * An event of another type starts with whom it's from, then says what happened.
 * @param {import('@converse/daemon/types').Event} event
 * @param {Object} options
 * @param {boolean} [options.json]
 * @param {boolean} [options.full] - Don't truncate the body.
 * @param {Date} [options.now]
 */
export function formatEvent(event, { json = false, full = false, now = new Date() } = {}) {
    if (event.type === 'draft') {
        const { type, action, draft } = event;
        return json ? formatJSON({ type, action, draft }) : `${action}  ${formatDraft(draft, { full, now })}`;
    }
    if (event.type !== 'message') {
        const { subscription: _subscription, ...fields } = event;
        return json ? formatJSON(fields) : `${escapeInvisible(describeEvent(event, { full }))}\n`;
    }
    const { type, message } = event;
    return json
        ? formatJSON({ type, message })
        : `${escapeInvisible(token(message.conversation))}  ${formatMessage(message, { full, now })}`;
}

/**
 * What happened, for an event that isn't a message or a draft. A text the
 * sender wrote comes last, as a JSON string, like a message's body.
 * @param {Extract<import('@converse/daemon/types').Event, { type: 'presence'|'request'|'invitation' }>} event
 * @param {{ full: boolean }} options
 */
function describeEvent(event, { full }) {
    /** @param {string|null|undefined} text */
    const written = (text) => (text ? `  ${formatBody(text, { full })}` : '');
    switch (event.type) {
        case 'presence': {
            const { from, presence, previous } = event.presence;
            return `${token(from)}  ${presence}  [was ${previous}]`;
        }
        case 'request':
            return `${token(event.request.from)}  [wants to subscribe]${written(event.request.note)}`;
        case 'invitation': {
            const { room, from, mediated, reason } = event.invitation;
            const how = mediated ? 'invites you, through the room, to' : 'invites you to';
            return `${from ? token(from) : 'someone'}  [${how} ${token(room)}]${written(reason)}`;
        }
    }
}

/**
 * One draft, on one line: its id, when it was queued, who it's for, and its body.
 * @param {import('@converse/daemon/types').Draft} draft
 * @param {Object} options
 * @param {boolean} [options.full] - Don't truncate the body.
 * @param {Date} [options.now]
 */
export function formatDraft(draft, { full = false, now = new Date() } = {}) {
    const time = new Date(draft.created);
    const [label, id] = draftTarget(draft) ?? [];
    const notes = [label && `${label.toLowerCase()} ${id}`, draft.action === 'upload' && 'file']
        .filter(Boolean)
        .map((note) => `[${note}]  `)
        .join('');
    const body = 'body' in draft ? draft.body : null;
    return (
        escapeInvisible(
            `${draft.id}  ${formatTime(time)} (${formatAgo(time, now)})  to ${draft.to}  ` +
                `${notes}${formatBody(body, { full })}`,
        ) + '\n'
    );
}

/**
 * One draft in full, for the user to review before sending it: who it's for,
 * who made it and when, the message it acts on, and its text as written, over
 * as many lines as it has. The text comes last and indented, so that nothing
 * it says can be mistaken for the lines above it, and its control characters
 * are shown escaped, so that what the user reads is what would be sent.
 * @param {import('@converse/daemon/types').Draft} draft
 * @param {import('@converse/daemon/types').MessageDTO|null} target - The message it acts on, if held
 * @param {Object} [options]
 * @param {Date} [options.now]
 */
export function formatDraftDetails(draft, target, { now = new Date() } = {}) {
    const time = new Date(draft.created);
    // The client that made the draft chose its consumer name and its text.
    const consumer = draft.consumer ? quote(draft.consumer) : 'an unnamed client';
    const lines = [
        `Draft ${draft.id}, made by ${consumer} ${formatTime(time)} (${formatAgo(time, now)})`,
        `To: ${escapeInvisible(draft.to)}`,
    ];
    const [label, id] = draftTarget(draft) ?? [];
    if (label) {
        const shown = target
            ? formatMessage(target, { now }).trimEnd()
            : `${escapeInvisible(id)} (no longer held here)`;
        lines.push(`${label}: ${shown}`);
    }
    if (draft.action === 'retract') return lines.join('\n') + '\n';

    if (draft.action === 'react') {
        lines.push(`Emoji: ${quote(draft.body)}`);
    } else if (draft.action === 'upload') {
        lines.push(`File: ${quote(draft.body)}`);
    } else {
        lines.push(
            'Text:',
            ...escapeInvisible(draft.body, INVISIBLE_IN_TEXT)
                .split('\n')
                .map((line) => `  ${line}`),
        );
    }
    return lines.join('\n') + '\n';
}

/**
 * What a draft acts on, if anything: how to say it, and the message's id.
 * @param {import('@converse/daemon/types').Draft} draft
 * @returns {[string, string]|null}
 */
function draftTarget(draft) {
    switch (draft.action) {
        case 'reply':
            return ['Replies to', draft.target];
        case 'correct':
            return ['Corrects', draft.target];
        case 'retract':
            return ['Retracts', draft.target];
        case 'react':
            return [draft.remove ? 'Withdraws a reaction from' : 'Reacts to', draft.target];
        default:
            return null;
    }
}

/** One scheduled message, on one line: id, delivery time, recipient and body. */
export function formatSchedule(schedule, { full = false } = {}) {
    const parked = schedule.parked ? `  NOT SENT: ${schedule.parked.message}` : '';
    return (
        escapeInvisible(
            `${schedule.id}  ${schedule.send_at}  to ${schedule.to}  ${formatBody(schedule.body, { full })}${parked}`,
        ) + '\n'
    );
}

/**
 * @param {string|null} text
 * @param {Object} options
 * @param {boolean} options.full
 */
function formatBody(text, { full }) {
    const chars = [...(text ?? '')];
    const truncated = !full && chars.length > MAX_BODY_LENGTH;
    const body = quote(truncated ? chars.slice(0, MAX_BODY_LENGTH).join('') : chars.join(''));
    const more = truncated ? ` [+${chars.length - MAX_BODY_LENGTH} chars, --full to show]` : '';
    return body + more;
}

/**
 * One conversation, on one line: its JID, the roster name (quoted, as it's
 * text someone else chose), how many messages are unread, and when it was last active.
 * @param {import('@converse/daemon/types').ConversationSummary} conversation
 * @param {Object} [options]
 * @param {Date} [options.now]
 */
export function formatConversation(conversation, { now = new Date() } = {}) {
    const name = conversation.name ? `  ${quote(conversation.name)}` : '';
    const last = conversation.last_activity ? formatAgo(new Date(conversation.last_activity), now) : 'never';
    return `${escapeInvisible(conversation.jid)}${name}  unread ${conversation.unread}  last active ${last}\n`;
}

/**
 * @param {Date} time
 */
export function formatTime(time) {
    return time.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

/**
 * @param {Date} time
 * @param {Date} now
 */
function formatAgo(time, now) {
    const seconds = Math.round((now.getTime() - time.getTime()) / 1000);
    if (seconds < 0) return 'in the future';
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
    if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
    return `${Math.floor(seconds / 86400)}d ago`;
}

/**
 * @param {number} seconds
 */
export function formatDuration(seconds) {
    const d = Math.floor(seconds / 86400);
    const h = Math.floor((seconds % 86400) / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    const parts = [d && `${d}d`, h && `${h}h`, m && `${m}m`, (s || seconds === 0) && `${s}s`].filter(Boolean);
    return parts.slice(0, 2).join(' ');
}

/**
 * Turns a `--since` value into an ISO 8601 time: either one already, or a
 * duration back from now such as `30m`, `2h` or `7d`.
 * @param {string} value
 * @param {Date} [now]
 * @returns {string}
 */
export function parseSince(value, now = new Date()) {
    const duration = value.match(/^(\d+)([smhd])$/);
    if (duration) {
        const unit = { s: 1, m: 60, h: 3600, d: 86400 }[duration[2]];
        return new Date(now.getTime() - Number(duration[1]) * unit * 1000).toISOString();
    }
    const time = Date.parse(value);
    if (Number.isNaN(time)) {
        throw new Error(
            `--since "${value}" is neither an ISO 8601 time (2026-10-23T09:00:00Z) nor a duration (30m, 2h, 7d).`,
        );
    }
    return new Date(time).toISOString();
}

/**
 * Text that came from someone else, as a JSON string, or `-` when there's none.
 * @param {string|null} text
 */
function quoted(text) {
    return text === null ? '-' : quote(text);
}

/**
 * One occupant of a room, on one line: nickname, presence, role, affiliation,
 * their JID if the room shows it, then their status message if they set one.
 * The nickname and status message are chosen by the occupant, so they're quoted.
 * @param {import('@converse/daemon/types').OccupantDTO} occupant
 */
export function formatOccupant(occupant) {
    // The daemon passes on only known presences, roles and affiliations, but an
    // older one sends no presence or status, and doesn't check the others.
    /** @param {string|null|undefined} text @param {string} fallback */
    const word = (text, fallback) => escapeInvisible(token(text || fallback));
    const status = occupant.status ? `  ${quote(occupant.status)}` : '';
    const fields = [
        quote(occupant.nick),
        word(occupant.presence, 'online'),
        word(occupant.role, 'none'),
        word(occupant.affiliation, 'none'),
        word(occupant.jid, '-'),
    ];
    return `${fields.join('  ')}${status}\n`;
}

/**
 * One room a service lists, on one line: its JID, then its name.
 * @param {import('@converse/daemon/types').RoomListing} room
 */
export function formatRoomListing(room) {
    return `${escapeInvisible(room.jid)}  ${quoted(room.name)}\n`;
}

/**
 * One contact, on one line: JID, presence, then the name.
 * @param {import('@converse/daemon/types').ContactSummary} contact
 */
export function formatContact(contact) {
    const request = contact.requesting
        ? `  [wants to subscribe${contact.request_message ? `: ${quote(contact.request_message)}` : ''}]`
        : '';
    return `${escapeInvisible(contact.jid)}  ${contact.presence}  ${quoted(contact.name)}${request}\n`;
}

/**
 * A contact in full: what the roster says, their vCard, and each client they
 * are connected with. Every field that came from the contact is quoted.
 * @param {import('@converse/daemon/types').ContactDetails} details
 */
export function formatContactDetails(details) {
    const lines = [
        `${escapeInvisible(details.jid)}  ${details.presence}  ${details.on_roster ? 'on roster' : 'not on roster'}`,
    ];
    lines.push(`  name: ${quoted(details.name)}`);
    if (details.vcard) {
        for (const [field, value] of Object.entries(details.vcard)) {
            if (value !== null) lines.push(`  ${field}: ${quoted(value)}`);
        }
    } else {
        lines.push('  vcard: could not be fetched');
    }
    if (!details.resources.length) lines.push('  no connected clients');
    for (const resource of details.resources) {
        const identities = resource.identities.map(
            ({ category, type, name }) => `${category}/${type}${name ? ` ${quote(name)}` : ''}`,
        );
        const status = resource.status === null ? '' : `, status ${quote(resource.status)}`;
        lines.push(
            `  client ${quote(resource.name)}: ${resource.presence}, priority ${resource.priority}${status}` +
                `; identities: ${identities.join(', ') || 'none known'}`,
        );
    }
    return lines.join('\n') + '\n';
}

/**
 * The devices of a conversation, one per line under a line saying whether encryption is on.
 * @param {import('@converse/daemon/types').DeviceList} list
 */
export function formatDeviceList(list) {
    const lines = [`${list.conversation}  encryption ${list.encrypted ? 'on' : 'off'}`];
    if (!list.devices.length) lines.push('  no OMEMO devices');
    for (const device of list.devices) lines.push('  ' + formatDevice(device).trimEnd());
    return lines.join('\n') + '\n';
}

/**
 * One device, on one line: its id, its trust, its fingerprint for each OMEMO
 * version, then notes, such as in what its versions differ.
 * @param {import('@converse/daemon/types').DeviceDTO} device
 */
export function formatDevice({ id, this_device, active, trust, versions }) {
    const is_mixed = versions.some((v) => v.trust !== trust);
    const notes = [
        this_device && 'this daemon',
        !active && 'inactive',
        ...versions.flatMap((v) => [
            is_mixed && `${v.version} ${v.trust}`,
            active && !v.active && `${v.version} inactive`,
            v.fingerprint === null && `no ${v.version} fingerprint yet`,
        ]),
    ].filter(Boolean);
    const fingerprints = versions.filter((v) => v.fingerprint !== null).map((v) => `${v.version} ${v.fingerprint}`);
    // The device's owner chose the id, so it mustn't pass as another line or column.
    const columns = [escapeInvisible(token(id)), trust, ...fingerprints];
    if (notes.length) columns.push(`(${notes.join(', ')})`);
    return columns.join('  ') + '\n';
}
