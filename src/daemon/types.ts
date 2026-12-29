export type Paths = {
    config: string; // The account configuration file
    runtime_dir: string; // Owner-only directory holding the full access socket and the pidfile
    socket: string; // Full access
    restricted_dir: string; // The restricted socket's own directory, so a sandbox can be given it alone
    restricted_socket: string; // Restricted access
    pidfile: string;
    record: string; // The running daemon's record, under the account's name: see DaemonRecord
    storage: string; // The headless database's directory
    log: string; // Where an auto-spawned daemon writes its output
    cursors: string; // Each consumer's read cursors
    audit: string; // Every send, draft and refusal, one JSON line each
    drafts: string; // Drafts not yet sent or withdrawn, and the id each was given
    rooms: string; // The rooms the daemon is meant to be in, and the nickname it uses in each
    stream: string; // What resuming the XEP-0198 stream takes, kept across restarts
};

// A configured account: a file in the accounts directory.
export type Account = {
    name: string; // The file's name without ".json"
    config: string; // The config file
    default: boolean; // Whether it's used when no account is named
};

// What a running daemon leaves in the runtime directory, so that clients find it by its account's name.
export type DaemonRecord = {
    account: string;
    jid: string; // The bare JID it was started with, which the config may since have changed
    pid: number;
    started: string; // ISO 8601
    socket: string;
    restricted_socket: string;
    pidfile: string;
    log: string;
};

/**
 * What a connection may do. Full is the user's own access; restricted is what
 * agents get. The level is fixed by the socket a connection arrives on.
 */
export type Access = 'full' | 'restricted';

/**
 * How a client connects to the daemon.
 */
export type ConnectOptions = {
    consumer?: string; // Who is connecting; defaults to the configured consumer
    access?: Access; // Which socket to connect to; defaults to full
    spawn?: boolean; // Whether to start a daemon if none is running; defaults to true
    env?: NodeJS.ProcessEnv;
};

// What `conversed --register` is asked to register, on its stdin.
export type RegisterRequest = {
    jid: string; // The bare JID
    config_path?: string; // The account's config file, whose password is used if it has one
    websocket_url?: string; // Without it, XEP-0156 discovery on the JID's domain
    token?: string; // An invite token (XEP-0445)
};

// What `conversed --register` prints on its stdout, as one line of JSON.
export type RegisterResult = {
    jid: string;
    generated: boolean; // Whether the password was made up, and stored in the keyring
};

// How `conversed --register` reports a failure, as one line of JSON on its stdout.
export type RegisterFailure = {
    error: {
        condition: import('@converse/headless').RegistrationCondition | 'error';
        message: string;
        fields?: string[]; // For "fields-required", those the server wants
    };
};

/**
 * How the account acts. "owner_only": restricted sends are drafts for the owner,
 * and direct only to the owner. "bot": restricted sends also go out directly to
 * the rooms and contacts the policy lists. "as_user": the account is the user's
 * own, and every restricted send is a draft, held until the user approves it.
 */
export type Mode = 'owner_only' | 'bot' | 'as_user';

/**
 * How a restricted send went: sent by the account itself, or queued for the owner.
 */
export type Route = 'direct' | 'draft';

/**
 * Where a restricted send went, as recorded in the audit log.
 */
export type Routing = { route: Route; mode: Mode };

export type Policy = {
    allow: string[]; // Bare JIDs that restricted sends may be drafted for
    direct: string[]; // Bare JIDs that restricted sends may go to directly, in "bot" mode
    rooms: string[]; // Bare JIDs of rooms that restricted access may send to, and join or leave
    rate_limit: {
        per_conversation: number; // Restricted sends to one contact per window
        per_room: number; // Restricted sends to one room per window
        overall: number; // Restricted sends to anyone per window
        window: number; // Seconds
    };
    presence: boolean; // Whether restricted access may change our presence
};

export type Config = {
    account: string; // The account's name
    jid: string; // Bare JID of the agent's account, which is the user's own in "as_user" mode
    owner: string; // Bare JID of the user, to whom drafts are delivered. The same as jid in "as_user" mode
    websocket_url?: string;
    resource: string;
    consumer: string; // The name a full access client goes by unless it gives another, and every restricted client's
    nick: string; // The nickname in rooms: the consumer, or in "as_user" mode the JID's local part
    access: Access; // The level the CLI connects at
    mode: Mode; // How the account acts, see Mode
    // Whether the owner may send a failed send again in the clear. Off unless the config says so.
    allow_unencrypted_resend: boolean;
    // The group, by name or number, that may reach the restricted socket. Unset keeps it owner-only.
    socket_group: string | null;
    // The sockets a client reaches the daemon on, when the config names them. Null for the derived ones.
    sockets: Sockets | null;
    policy: Policy;
    rooms: string[]; // The rooms the daemon is to be in, from "rooms" in the config file
    settings: Record<string, unknown>; // Passed through to converse.initialize
    paths: Paths;
};

/**
 * Sockets the config names, for a client that reaches a daemon running on
 * another host, such as through an SSH socket forward. The daemon never
 * listens on them, and a client never starts a daemon for them.
 */
export type Sockets = {
    socket: string | null; // Full access, null if the config names only the restricted socket
    restricted_socket: string | null; // Restricted access, null if the config names only the full one
};

export type Status = {
    connected: boolean;
    authenticated: boolean; // Whether login has finished. Until then, nothing can be sent
    jid: string | null; // The full JID once bound
    resumed: boolean; // Whether the current session was resumed (XEP-0198) after a dropped connection
    pid: number;
    started: string; // ISO 8601
    uptime: number; // Seconds
    rooms: { jid: string; entered: boolean }[]; // The rooms the daemon is meant to be in, and whether it's in each now
};

/**
 * The DTOs below are what clients see of headless's models. They're part of
 * the protocol (see PROTOCOL_VERSION).
 */

export type ConversationDTO = {
    jid: string; // Bare JID of the contact or room
    type: 'chat' | 'groupchat'; // A groupchat is a MUC room
    name: string | null; // The roster name for a contact, or the room's name for a room
};

// How a message was encrypted. Only OMEMO (XEP-0384) so far.
export type Encryption = {
    scheme: 'omemo';
    status: 'decrypted' | 'undecryptable';
    error: string | null; // Why it couldn't be decrypted, for the user to read
};

export type DeviceTrust = 'trusted' | 'untrusted' | 'undecided';

// What a device has for one version of OMEMO: `eu.siacs.conversations.axolotl` or `urn:xmpp:omemo:2`.
export type DeviceVersionDTO = {
    version: 'legacy' | 'omemo2';
    active: boolean; // Whether the device is still listed for this version
    trust: DeviceTrust;
    // The identity key in the form this version publishes it, as hex, or null if the bundle couldn't be fetched
    fingerprint: string | null;
};

// One of a conversation's OMEMO devices, or one of the account's own.
export type DeviceDTO = {
    id: string; // Untrusted: the device's owner chose it
    this_device: boolean; // Whether this is the daemon's own device
    active: boolean; // Whether it's still listed for at least one version
    trust: DeviceTrust; // The trust that its versions share, or "undecided" if they differ
    versions: DeviceVersionDTO[]; // One for each OMEMO version it supports
};

export type DeviceList = {
    conversation: string; // Bare JID
    encrypted: boolean; // Whether OMEMO is on for the conversation, so that sends are encrypted
    devices: DeviceDTO[];
};

export type MessageDTO = {
    // The server's stanza-id (XEP-0359) if it assigned one, else the
    // origin-id, else the stanza's id attribute. Commands that target a
    // message accept any of the three, or a unique prefix of this one.
    id: string;
    conversation: string; // Bare JID
    // In a chat, the sender's bare JID. In a room, the sender's occupant JID,
    // the room's JID with the sender's nickname as resource.
    from: string;
    nick: string | null; // In a room, the sender's nickname; null in a chat
    direction: 'incoming' | 'outgoing';
    time: string; // ISO 8601
    // Untrusted: written by whoever sent the message. A reply's quote of what
    // it answers, kept for clients that don't know replies, is left out.
    body: string | null;
    // How the message was encrypted, or null if it wasn't. An undecryptable
    // message has a null body, and its error says why.
    encryption: Encryption | null;
    // The message this one replies to (XEP-0461): its id as above if we hold
    // it, else the id the reply gave.
    reply_to: string | null;
    // When the message was last corrected (XEP-0308), ISO 8601. The body is the
    // corrected text. The id may then change, but the old one still finds it.
    edited: string | null;
    // When the message was retracted (XEP-0424), by its sender or a room's
    // moderator, ISO 8601. The body of a retracted message is null.
    retracted: string | null;
    // The reactions to the message (XEP-0444): for each emoji, who reacted with
    // it. A reactor is named like `from`: a bare JID in a chat, an occupant JID
    // in a room, or the room's opaque occupant id if the occupant isn't known.
    reactions: Record<string, string[]>;
    // "received" for a message from someone else, "sent" for one of ours that
    // went out, "failed" for one of ours that didn't, or that a room turned
    // down, and "pending" for one of ours that was written without a connection
    // and is sent once there is one. A failed or pending send stays in the
    // history, but it isn't counted in the inbox, unread counts or activity.
    status: 'received' | 'sent' | 'failed' | 'pending';
    // Why a failed send failed, as headless names it, such as "no-omemo-devices".
    // For a send a room didn't take, "not-in-room", or the room's error
    // condition, such as "forbidden". Null for any other message.
    error_code: string | null;
    // When one of our messages was confirmed, ISO 8601: in a room, when the
    // room echoed it back to us; in a chat, when the recipient's client sent a
    // receipt (XEP-0184), which not every client does. A correction is
    // confirmed afresh. Null until then, and for a message from someone else.
    delivered: string | null;
};

/**
 * Someone in a room, as `rooms.occupants` shows them.
 */
export type OccupantDTO = {
    nick: string;
    jid: string | null; // Their bare JID, when the room reveals it
    presence: string; // "online", "chat", "away", "xa" or "dnd", from their presence in the room. Anything else shows as "online"
    status: string | null; // Their status message in the room, or null if they set none. Untrusted
    role: string; // "moderator", "participant", "visitor" or "none". Anything else shows as "none"
    affiliation: string; // "owner", "admin", "member", "outcast" or "none". Anything else shows as "none"
};

/**
 * A room the daemon has joined, or a room on a service, as `rooms.discover` lists it.
 */
export type RoomListing = {
    jid: string;
    name: string | null;
};

/**
 * A room setting's value, as `rooms.config` shows it: a boolean for a yes/no
 * setting, a list for one that takes several values, else a string, or null
 * if it's unset. A password shows as "(hidden)".
 */
export type RoomSetting = boolean | string | string[] | null;

/** JIDs by affiliation: "owner", "admin", "member" or "outcast". */
export type AffiliationLists = Record<string, string[]>;

/** A JID given an affiliation in a room. */
export type AffiliationGrant = { jid: string; affiliation: string };

/** A JID listed under an affiliation that would have demoted it, banned it or lifted its ban. */
export type AffiliationKept = {
    jid: string;
    affiliation: string; // The one it kept
    asked: string; // The one it was listed under
};

/** A setting `rooms.configure` changed, or would change. */
export type SettingChange = { name: string; from: RoomSetting; to: RoomSetting };

export type RoomCreated = {
    created: boolean; // False if the room was there already, in which case it was left as it is
    conversation: ConversationDTO;
    nick: string | null; // Ours there, if we're in it
    settings: Record<string, RoomSetting> | null; // The new room's settings, or null if it wasn't created
    affiliations: AffiliationGrant[]; // Those given in the new room
    kept: AffiliationKept[]; // Those not given, as they'd have taken an affiliation away, such as ours
};

export type RoomConfig = {
    room: string;
    settings: Record<string, RoomSetting>; // By name, which `rooms.create` and `rooms.configure` take as they are
    affiliations: AffiliationLists; // The lists the room showed us
    fields: {
        name: string;
        type: string; // The XEP-0004 field type
        label: string | null; // As the server words it. Untrusted
        value: RoomSetting;
        options: string[] | null; // The values a list setting takes
    }[];
};

export type RoomConfigured = {
    room: string;
    dry_run: boolean; // If true, nothing was changed
    changes: SettingChange[];
    affiliations: AffiliationGrant[];
    kept: AffiliationKept[]; // Those not given, as they'd have taken an affiliation away
};

export type MessageList = {
    conversation: ConversationDTO;
    messages: MessageDTO[]; // Oldest first
    // Whether there may be older messages to page back to, with `before`. True with no
    // messages, if a long stretch of the archive had none: the same request then gets further.
    more: boolean;
    // Whether messages of the period asked for may be left out, since the
    // server's archive couldn't be reached, or there is none.
    missing: boolean;
};

/**
 * The messages a search found. "server" means the server's own full-text
 * search of its archive (XEP-0431); "local" means the messages held locally,
 * which is where the search goes when the server can't, or fails.
 */
export type SearchResult = {
    method: 'server' | 'local';
    messages: MessageDTO[]; // Oldest first, each naming its conversation
};

// What a send says it's for: a MUC ("groupchat"), or one person ("chat").
export type SendType = 'chat' | 'groupchat';

/**
 * A send the agent asked for that didn't go to its recipient. In "owner_only"
 * and "bot" modes it went to the owner as text, and the owner sends it
 * themselves, from their own client, or doesn't. In "as_user" mode it's held
 * in the daemon until the user sends it with `drafts.send`, or withdraws it.
 * Only "as_user" drafts corrections, retractions and withdrawn reactions.
 */
export type Draft = {
    id: string; // Short, and unique for the account, e.g. "d17"
    to: string; // Bare JID
    type?: SendType; // As the send that queued it said, if it did
    consumer: string | null; // Who queued it
    created: string; // ISO 8601
} & DraftAction;

/**
 * What a draft does when it's sent, and only what that needs. Each body is
 * untrusted: the consumer that queued the draft wrote it. Each target is the
 * id of the message the draft acts on.
 */
export type DraftAction =
    | { action: 'send'; body: string } // A new message
    | { action: 'reply'; body: string; target: string }
    | { action: 'correct'; body: string; target: string } // The target is our message that it replaces
    | { action: 'retract'; target: string } // The target is our message that it retracts
    | { action: 'react'; body: string; target: string; remove: boolean } // The body is the emoji. Remove withdraws it
    | { action: 'upload'; body: string }; // The body is the uploaded file's URL, shared as a file

// The send policy's rules, each of which can refuse a restricted send.
export type PolicyRule = 'allowlist' | 'room_allowlist' | 'rate_conversation' | 'rate_room' | 'rate_overall';

// A transient refusal lets the same send through later: a rate limit's window moves on.
export type Refusal = { allowed: false; rule: PolicyRule; message: string; transient: boolean };

// Whether the send policy lets a restricted send through, and by which route.
export type Verdict = { allowed: true; route: Route } | Refusal;

// Carries out a send directly, or as the given route.
export type SendRoute = (routing?: Routing) => Promise<SendResult>;

/**
 * What a send came to. A refused send says which rule refused it, and what to
 * do about it. A draft was not sent: in "owner_only" and "bot" modes its text
 * went to the owner, and in "as_user" mode it waits for the user's approval.
 * A pending send was accepted, but the connection dropped before it went out:
 * it's sent once the daemon is connected again.
 */
export type SendResult =
    | { outcome: 'sent'; message: MessageDTO }
    | { outcome: 'pending'; message: MessageDTO }
    | { outcome: 'scheduled'; schedule: ScheduleDTO }
    | { outcome: 'refused'; rule: PolicyRule; message: string; transient: boolean }
    | { outcome: 'draft'; draft_id: string };

export type ScheduleDTO = {
    id: string;
    to: string;
    body: string; // Untrusted: written by the consumer that scheduled it
    send_at: string; // ISO 8601
    created: string; // ISO 8601
    consumer: string | null;
    access: Access;
    reply_to: string | null;
    correct: string | null;
    // Set when the message won't be sent without the owner: policy refused it
    // at due time, or sending it kept failing (rule "failed"). It's kept, not sent.
    parked: { rule: string; message: string; at: string } | null;
};

/**
 * An entry in the audit log. The body of a message isn't recorded.
 */
export type AuditEntry = {
    consumer: string | null;
    to: string; // Bare JID
    // "failed" for a send the room didn't take: it's kept as a failed send
    outcome: 'sent' | 'pending' | 'refused' | 'draft' | 'rejected' | 'failed';
    id?: string; // The DTO id, for a send
    draft?: string; // The draft's id, for a draft, a rejection, or a draft sent on approval
    approved_by?: Access; // For a draft sent on approval ("as_user" mode): the access level that approved it
    rule?: string; // For a refusal
    action?: 'reply' | 'correct' | 'retract' | 'react' | 'upload' | 'resend';
    target?: string; // The id of the message acted on
    mode?: Mode; // For a restricted send, a refusal of one, or a draft's rejection or approval
    route?: Route; // For a restricted send that was sent or drafted, and a draft's rejection or approval
    unencrypted?: boolean; // For a resend of a failed send in the clear
    error_code?: string; // For a failed send, as in MessageDTO's error_code
};

export type Hello = {
    protocol: number;
    consumer: string;
    access: Access;
    mode: Mode; // How the account acts, for a client without the config
    jid: string | null;
};

/**
 * What a method handler gets to reach the connection it was called on.
 */
export type Client = {
    access: Access; // Set by the socket the connection arrived on
    consumer: string | null; // Set by `hello`: the configured consumer on a restricted connection
    notify(_params: Record<string, unknown>): void; // Sends an `event` notification
    // Whether an event sent now can still be written. False once the daemon has ended the
    // connection, before it has closed.
    writable(): boolean;
    closed: boolean; // Set once the connection has closed
};

// What an event's filters look at: a message, or a draft read as one. An event of another type has only a sender.
export type FilteredMessage = Pick<MessageDTO, 'conversation' | 'direction' | 'body'>;

export type EventFilter = {
    conversation?: string; // Bare JID
    from?: string; // Bare JID
    direction?: 'incoming' | 'outgoing';
    mention?: boolean; // The body names us: by our nickname in a room, else by our JID's name
};

/**
 * What the from and mention filters are matched against, which a message's
 * DTO doesn't carry for a room.
 */
export type EventSender = {
    sender: string | null; // The sender's bare JID. In a room, null unless the room reveals it.
    own_name: string | null; // The name we're addressed by: our nickname in a room, else our JID's name
};

export type EventType = 'message' | 'draft' | 'presence' | 'request' | 'invitation';

/**
 * What a client subscribed to: the events a filter matches, made with
 * `events.subscribe`, or each live message, given to another module's
 * listener, which sends what it chooses, as `inbox.subscribe` does.
 */
export type Subscription = { client: Client } & (
    | {
          type: EventType;
          filter: EventFilter;
          once: boolean; // Ends after the first event it sends
      }
    | { listener: MessageListener }
);

/** Told of each message as it's stored, unless it came from the archive. */
export type MessageListener = (
    _chatbox: import('@converse/headless').ChatBox,
    _message: import('@converse/headless').BaseMessage,
    _dto: MessageDTO,
) => void;

/**
 * The `event` notifications a client receives once it has subscribed. A draft
 * event is sent to subscribers of type "draft", whatever the draft's action.
 */
export type Event = { subscription: number } & (
    | { type: 'message'; message: MessageDTO }
    | { type: 'draft'; action: 'queued' | 'sent' | 'rejected'; draft: Draft }
    | { type: 'presence'; presence: PresenceChange }
    | { type: 'request'; request: ContactRequest }
    | { type: 'invitation'; invitation: RoomInvitation }
);

/** A contact's availability changed. */
export type PresenceChange = {
    from: string; // Bare JID
    presence: string; // "online", "chat", "away", "xa", "dnd" or "offline", from the contact's best resource
    previous: string; // What it was before, likewise
};

/** Someone asked to see our presence, and wasn't answered yet. */
export type ContactRequest = {
    from: string; // Bare JID
    note?: string | null; // What they wrote with it. Untrusted, so a restricted connection doesn't get the field
};

/** Someone invited us to a room. Nothing was accepted or declined. */
export type RoomInvitation = {
    room: string; // Bare JID
    // Bare JID. For a mediated invitation it's the room's word, and null if the room doesn't reveal it.
    from: string | null;
    mediated: boolean; // Sent through the room (XEP-0045), not directly (XEP-0249)
    reason?: string | null; // What they wrote with it. Untrusted, so a restricted connection doesn't get the field
};

/**
 * Where a consumer has read up to in one conversation: the arrival mark of
 * the last message it has been given there. Arrival, not the message's time,
 * so that a message that comes in late, with a time before what was read,
 * is still news.
 */
export type Cursor = {
    arrived: number; // An arrival mark, see `createCursors().nextArrival`
};

export type ConsumerCursors = {
    created: string; // When the consumer was first seen, ISO 8601
    conversations: Record<string, Cursor>; // Keyed by bare JID
};

export type CursorState = {
    consumers: Record<string, ConsumerCursors>;
};

/**
 * A conversation as `conversations.list` shows it, with what's unread for the
 * consumer that asked.
 */
export type ConversationSummary = ConversationDTO & {
    unread: number; // Incoming messages after the consumer's cursor
    last_activity: string | null; // ISO 8601 time of the newest message, of either direction
};

/**
 * The messages `inbox.read` returns for one conversation, oldest first.
 */
export type InboxGroup = {
    conversation: ConversationDTO;
    messages: MessageDTO[];
};

export type Inbox = {
    conversations: InboxGroup[]; // Most recent activity first
};

// What `inbox.subscribe` answers: the inbox so far, and the subscription that streams the rest.
export type InboxSubscription = Inbox & {
    subscription: number;
};

/**
 * A roster contact as `contacts.list` shows it.
 */
export type ContactSummary = {
    jid: string; // Bare JID
    name: string | null; // The roster nickname, or the vCard name. Set by the contact, so untrusted
    presence: string; // "online", "chat", "away", "xa", "dnd" or "offline", from the contact's best resource
    requesting: boolean; // They asked to see our presence, and haven't been answered
    request_message?: string | null; // The note they sent with that request. Untrusted, so a restricted connection doesn't get the field
};

/**
 * A client a contact is connected with, as `contacts.whois` shows it.
 */
export type ResourceDTO = {
    name: string; // The resource, e.g. "mobile"
    presence: string; // As ContactSummary.presence, for this resource alone
    priority: number;
    status: string | null; // The resource's status message. Untrusted
    identities: { category: string; type: string; name: string | null }[]; // From disco#info, empty if it didn't answer
};

/**
 * What `contacts.whois` knows about a JID. Any JID is accepted, not only
 * roster contacts, so `on_roster` says which this is.
 */
export type ContactDetails = {
    jid: string;
    name: string | null;
    on_roster: boolean;
    presence: string;
    vcard: {
        fullname: string | null; // Untrusted, like everything in a vCard
        nickname: string | null;
        email: string | null;
        url: string | null;
        role: string | null;
    } | null; // Null if the vCard couldn't be fetched
    resources: ResourceDTO[];
};

/**
 * Our own presence, as `presence.set` leaves it.
 */
export type PresenceDTO = {
    show: string; // "online", "chat", "away", "xa" or "dnd"
    status_message: string | null;
};

/**
 * How many bytes of large request lines are held at once, across every
 * connection that shares it.
 */
export type LineBudget = {
    held: number;
};

/**
 * Handles one line a client sent: the response to send, without its `jsonrpc`
 * member, or null for a notification; and whether to close the connection after it.
 */
export type RequestHandler = (line: string) => Promise<{
    response: object | null;
    close: boolean;
    after?: (() => void)[]; // To run once the response is written, in order
}>;

// The request a method is answering, as the dispatcher passes it.
export type Call = {
    // Runs `fn` once the response is written, before anything sent after it, such as events.
    // Not for a method that fails.
    afterReply(_fn: () => void): void;
};
