import { ModelAttributes } from '@converse/skeletor';

export type PresenceTypes =
    | null
    | 'available'
    | 'unavailable'
    | 'error'
    | 'probe'
    | 'subscribe'
    | 'subscribed'
    | 'unsubscribe'
    | 'unsubscribed';
export type PresenceShowValues = 'chat' | 'away' | 'dnd' | 'xa';

// Parsed attributes from an incoming presence
export type PresenceAttributes = Record<string | number, unknown> & {
    bare_jid: string; // The bare JID of the sender
    from: string; // The full JID of the sender (`from` attribute of the stanza)
    nickname?: string;
    status?: string;
    resource: string;
    type: PresenceTypes;
    priority: number;
    show?: PresenceShowValues;
    timestamp: string;
    is_delayed?: boolean; // Sent earlier (XEP-0203), as in a server's answer to a presence probe
};

// What the `contactPresenceReceived` event is triggered with
export type ContactPresenceEventData = {
    contact: import('./contact').default;
    previous: string; // The contact's status before this presence, as `getStatus` returns it
    is_initial: boolean; // The presence was there before we connected, and we're only now told of it
};

// Attributes for constructing an outgoing presence
export type PresenceModelAttrs = ModelAttributes & {
    jid?: string;
    presence: PresenceTypes | 'offline';
    show?: string;
    is_bot?: boolean; // One of the online resources advertises the client/bot identity
};

export type RosterContactUpdateAttrs = {
    nickname?: string; // The name of that user
    groups?: string[]; // Any roster groups the user might belong to
};

/**
 * There are four primary presence subscription states (these states are
 * described from the perspective of the user, not the contact):
 *
 * none: The user does not have a subscription to the contact's
 *     presence, and the contact does not have a subscription to the
 *     user's presence.
 *
 * to: The user has a subscription to the contact's presence, but the
 *     contact does not have a subscription to the user's presence.
 *
 * from: The contact has a subscription to the user's presence, but the
 *     user does not have a subscription to the contact's presence.
 *
 * both: Both the user and the contact have subscriptions to each
 *     other's presence (i.e. the union of 'from' and 'to').
 */
export type subscriptionState = 'none' | 'to' | 'from' | 'both';

export type RosterContactAttributes = {
    jid: string;
    subscription?: subscriptionState;
    ask?: 'subscribe'; // The Jabber ID of the user being added and subscribed to
    name?: string; // The name of that user
    groups?: string[]; // Any roster groups the user might belong to
    requesting?: boolean; // They asked to see our presence, and we haven't answered
    request_message?: string | null; // The note they sent with that request. Untrusted
};

// A contact that someone suggests we add (XEP-0144)
export type SuggestedContact = {
    jid: string; // Their bare JID
    name?: string; // Chosen by who suggests them, so it may be misleading
    groups: string[]; // The roster groups to put them in
};

// Contacts that someone suggests we add, as the `confirmRosterSuggestion` hook is called with
export type RosterSuggestion = {
    from: string; // The bare JID of who suggests them, who needn't be a contact
    contacts: SuggestedContact[];
};

export type ContactDisplayNameOptions = {
    no_jid?: boolean; // If true, null will be returned instead of the JID
    context?: 'roster'; // The context in which the display name is being requested
};

export type ContactsStateAttrs = ModelAttributes & {
    collapsed_groups: string[];
};
