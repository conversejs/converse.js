export type IO = {
    out(text: string): void; // Results
    err(text: string): void; // Errors, and what to do about them
    env: NodeJS.ProcessEnv;
    stdin?: NodeJS.ReadStream; // Where `send` reads a body given no text
    // Aborts when the user stops the command: Ctrl-C, SIGTERM, or a closed stdout. Only a
    // command that runs until stopped asks for it, since asking keeps those from ending the process.
    stopSignal?(): AbortSignal;
};

export type Options = {
    json?: boolean; // Print JSON rather than text
    full?: boolean;
    limit?: string;
    before?: string;
    since?: string;
    from?: string;
    conversation?: string;
    mention?: boolean;
    type?: string; // The type of event to wait for
    timeout?: string; // Seconds
    batch?: string; // Seconds a stream gathers events for, before printing them together
    drafts?: boolean; // Stream draft events too
    inbox?: boolean; // Stream the inbox: catch up first, and mark what's printed seen
    account?: string; // The account's name, which picks its daemon
    all?: boolean; // Every account's, for "daemon status"
    'reply-to'?: string; // The id of the message a send replies to
    correct?: string; // The id of our message a send corrects
    at?: string; // When a send is scheduled for
    muc?: boolean; // Send to a MUC
    chat?: boolean; // Send to one person, never to a MUC
    unencrypted?: boolean; // Resend without encryption
    remove?: boolean; // Withdraw a reaction
    nick?: string; // The nickname to join a room with
    reason?: string; // Why a room is destroyed, or someone is invited to it
    file?: string; // A JSON file with a room's settings and affiliations, or "-" for stdin
    set?: string[]; // Room settings, each as name=value
    member?: string[]; // JIDs to make members of a room
    name?: string; // The name to give a contact on the roster
    group?: string[]; // Roster groups to put a contact in
    approve?: boolean; // Let a contact see our presence before they ask
    unban?: string[]; // JIDs whose ban in a room is to be lifted
    'dry-run'?: boolean; // Say what would change, and change nothing
    create?: boolean; // Create a room that a join finds missing, without asking
    'websocket-url'?: string; // The websocket URL to register an account through
    output?: string; // The file to write an export to
    force?: boolean; // Overwrite that file if it exists
    token?: string; // An invite token to register an account with (XEP-0445)
};

export type Context = IO & {
    args: string[]; // The positionals after the command's name
    options: Options;
    hello?: import('@converse/daemon/types').Hello; // The daemon's, once a request has connected
    socket_path?: string; // The socket that request reached the daemon on
};

// A command line option, as a command declares it. Declare one with flag() or option().
export type Option = {
    name: string; // The long name, without the dashes
    type: 'boolean' | 'string'; // Whether it takes a value
    value?: string; // How help shows the value it takes, such as "<n>"
    short?: string; // The one-letter name, if it has one
    help: string; // What it does
    multiple?: boolean; // Whether it may be given more than once, its values then coming as a list
};

// A command: what help says about it, and what it does.
export type Command = {
    summary: string; // One line, for the overview
    description: string; // Paragraphs, separated by blank lines
    args?: [string, string][]; // Each argument, and what it is
    options?: Option[];
    exits?: number[]; // The exit codes besides those every command has
    examples: string[];
    streams?: boolean; // Its stdout is a stream of events, so with --json its errors go to stderr alone
    run(ctx: Context): number | Promise<number>; // Resolves to the exit code
};
