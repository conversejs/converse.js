import { RSMQueryOptions } from '../../shared/types';
import { RSM } from '../../shared/rsm';
import BaseMessage from '../../shared/message';

export type MAMQueryOptions = {
    end?: string; // A date string in ISO-8601 format, before which messages should be returned.
    start?: string; // A date string in ISO-8601 format, after which messages should be returned.
    fulltext?: string; // Text to match in the messages, by the server's full-text search (XEP-0431).
    with?: string; // A JID against which to match messages, according to either the `to` or `from` attribute.
    // An item in a MUC archive matches if the publisher of the item matches the JID.
    // If `with` is omitted, all messages that match the rest of the query will be returned, regardless of to/from
    // addresses of each message.
};

export type FetchArchivedMessagesOptions = {
    mam?: MAMQueryOptions;
    rsm?: RSMQueryOptions;
};

// The options that can be passed in to the api.archive.query method
export type ArchiveQueryOptions = FetchArchivedMessagesOptions & {
    is_groupchat?: boolean; // Whether the MAM archive is for a groupchat.
};

export type MAMQueryResult = {
    messages: BaseMessage[];
    rsm?: RSM; // You can call `next()` or `previous()` on this,
    // to get the RSM query parameters for the next or previous page in the result set.
    complete?: boolean;
    error?: Error;
};

// A query for what a conversation's archive has that's newer than what's held locally
export type CatchUp = {
    options: FetchArchivedMessagesOptions;
    answered?: boolean; // Whether the archive answered, once that's known
    result?: Promise<MAMQueryResult | undefined>;
};

// A page of a conversation's history
export type ArchivePage = {
    messages: BaseMessage[]; // Oldest first
    // Whether there may be older messages to page back to: false once the page
    // reaches `since`, or the start of the history, or what couldn't be fetched.
    more: boolean;
    // Whether messages that belong in the page, or right before it, may be left
    // out, since the archive couldn't be reached, or there is none.
    missing: boolean;
};

// The options that can be passed in to the api.archive.page method
export type ArchivePageOptions = {
    limit: number; // How many messages the page has, at most
    before?: BaseMessage; // A message held in the conversation: the page ends before it
    since?: number; // Milliseconds since the epoch: the page has no messages older than this
    // Which messages count towards the page. Placeholders for unfetched history never do.
    filter?: (message: BaseMessage) => boolean;
};
