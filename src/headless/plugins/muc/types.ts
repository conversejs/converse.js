import { ModelAttributes } from '@converse/skeletor';
import { CHAT_STATES } from '../../shared/constants';
import { MessageAttributes, Reference } from '../../shared/types';
import MUC from './muc';

export type MUCStatusCode =
    | '100'
    | '101'
    | '102'
    | '103'
    | '104'
    | '110'
    | '170'
    | '171'
    | '172'
    | '173'
    | '174'
    | '201'
    | '210'
    | '301'
    | '303'
    | '307'
    | '321'
    | '322'
    | '332'
    | '333';

export type MUCConfigAttributes = ModelAttributes & {
    changesubject?: boolean;
};

export type DefaultMUCAttributes = {
    bookmarked?: boolean;
    chat_state: typeof CHAT_STATES;
    closed: boolean;
    has_activity: boolean; // XEP-437
    hidden: boolean;
    hidden_occupants: boolean;
    message_type: 'groupchat';
    name: string;
    num_unread: number;
    num_unread_general: number;
    roomconfig: object;
    time_opened: number;
    time_sent: string;
    type: 'chatroom';
};

// An invitation to a groupchat, as the `roomInviteReceived` event is triggered with
export type MUCInvitation = {
    jid: string; // The bare JID of the groupchat
    // The bare JID of who invited us. For a mediated invitation, that's what the groupchat says,
    // and it's null where the groupchat doesn't reveal it.
    from: string | null;
    mediated: boolean; // Sent through the groupchat (XEP-0045), not directly (XEP-0249)
    reason: string | null; // Written by who invited us, so untrusted
    password: string | null; // For entering the groupchat
};

// An object containing the parsed {@link MUCMessageAttributes} and current {@link MUC}.
export type MUCMessageEventData = {
    stanza?: Element; // Absent for XEP-0316 MEP notifications
    attrs: MUCMessageAttributes | MEPMessageAttributes;
    chatbox: MUC;
};

export type MUCAttributes = DefaultMUCAttributes & {
    jid: string;
    nick: string;
    password: string;
    recreated_at?: string; // When the room was found to have been created anew (ISO 8601)
};

type ExtraMUCAttributes = {
    activities: Array<object>; // A list of objects representing XEP-0316 MEP notification data
    from_muc: string; // The JID of the MUC from which this message was sent
    from_real_jid: string; // The real JID of the sender, if the server stated it (see getRealJID in parsers.js)
    moderated: string; // The type of XEP-0425 moderation (if any) that was applied
    moderated_by: string; // The JID of the user that moderated this message
    moderated_id: string; // The  XEP-0359 Stanza ID of the message that this one moderates
    moderation_incomplete: boolean; // Set when some versions of a corrected message we moderated could not be retracted
    moderation_reason: string; // The reason provided why this message moderates another
    occupant_id: string; // The XEP-0421 occupant ID
    codes: MUCStatusCode[];
    is_forwarded: boolean; // Whether the message contains a XEP-0297 forwarded message
};

export type MUCMessageAttributes = MessageAttributes & ExtraMUCAttributes;

// A XEP-0316 MEP notification, parsed from an <activity> element
export type MEPActivityAttributes = {
    from: string; // The JID of the MUC which sent the notification
    msgid: string; // The id of the message stanza
    message: string; // The text of the activity
    reason?: string; // The reason given for the activity
    references: Reference[]; // XEP-0372 references, e.g. mentions, in the text
    type: 'mep';
};

// The attributes of a MUC message, merged with those of one of its XEP-0316 MEP activities
export type MEPMessageAttributes = Omit<MUCMessageAttributes, 'type'> & MEPActivityAttributes;

export type MUCAffiliation = 'owner' | 'admin' | 'member' | 'outcast' | 'none';
export type MUCRole = 'moderator' | 'participant' | 'visitor' | 'none';

export type NonOutcastAffiliation = 'admin' | 'owner' | 'member';

// A change of affiliation for one user, as passed to `api.rooms.affiliations.set`
export type AffiliationChange = {
    jid: string;
    affiliation: MUCAffiliation;
    reason?: string;
};

// The affiliations a groupchat keeps a list of
export type AffiliationListName = 'owner' | 'admin' | 'member' | 'outcast';

// A groupchat's affiliation lists, as bare JIDs. A list we may not see is left out.
export type AffiliationLists = Partial<Record<AffiliationListName, string[]>>;

// An affiliation given, as `api.rooms.affiliations.grant` gives them
export type AffiliationGrant = {
    jid: string;
    affiliation: MUCAffiliation; // "none" for a lifted ban
};

// A JID that kept its affiliation, though listed under another
export type AffiliationKept = {
    jid: string;
    affiliation: MUCAffiliation; // The one it kept
    asked: MUCAffiliation; // The one it was listed under
};

export type AffiliationGrants = {
    granted: AffiliationGrant[];
    kept: AffiliationKept[];
};

// A field of a groupchat's configuration form (XEP-0045 § 10.2)
export type RoomConfigField = {
    var: string; // The field's full name
    name: string; // Its name without the "muc#roomconfig_" prefix
    type: string; // Its XEP-0004 type, "text-single" when the form gives none
    label: string | null;
    values: string[]; // What it's set to, as the form sends it
    options: string[] | null; // The values a list field takes, if it says
};

// A setting's value: a boolean for a yes/no field, a list for one that takes several values,
// else a string, or null if it's unset
export type RoomSetting = boolean | string | string[] | null;

export type RoomSettingChange = {
    name: string;
    from: RoomSetting;
    to: RoomSetting;
};

// A groupchat's configuration, as its owner sees it
export type RoomConfiguration = {
    fields: RoomConfigField[];
    settings: Record<string, RoomSetting>; // By name, but for a password, so that they can be given to another room as they are
};

// What setting a groupchat's configuration changed, or would change
export type RoomConfigurationChange = RoomConfiguration & {
    // The form and settings as they are, or would be, after the change
    changes: RoomSettingChange[];
};

/**
 * Either the JID or the nickname (or both) will be available.
 */
export type MemberListItem = {
    affiliation: MUCAffiliation;
    role?: MUCRole;
    jid?: string;
    nick?: string;
};

/**
 * Object representing a XEP-0371 Hat
 */
export type MUCHat = {
    title: string;
    uri: string;
};

export type MUCPresenceItemAttributes = {
    actor?: {
        nick?: string;
        jid?: string;
    };
    affiliation?: MUCAffiliation;
    jid?: string;
    nick: string;
    reason?: string;
    role?: MUCRole;
};

export type MUCDestroyed = {
    moved_jid?: string; // Where the MUC's occupants are asked to go instead
    reason?: string;
};

export type MUCPresenceAttributes = MUCPresenceItemAttributes & {
    codes: MUCStatusCode[];
    destroyed?: MUCDestroyed; // Set if the MUC has been destroyed
    from: string; // The sender JID (${muc_jid}/${nick})
    hats: Array<MUCHat>; // An array of XEP-0317 hats
    image_hash?: string;
    is_self: boolean;
    muc_jid: string; // The JID of the MUC in which the presence was received
    nick: string; // The nickname of the sender
    occupant_id: string; // The XEP-0421 occupant ID
    show: string;
    states: Array<string>;
    status?: string;
    type: string; // The type of presence
};

export type OccupantData = {
    jid?: string;
    nick?: string;
    occupant_id?: string; // The XEP-0421 unique occupant id
    affiliation?: MUCAffiliation | null; // Undefined when the source (e.g. a message) doesn't state one
};

// XEP-0433 Extended Channel Search

export type ChannelSearchProtocol = 'xep-0433' | 'muclumbus';

export type ChannelSearchSortKey = 'nusers' | 'address';

// Why we're not querying a search service. The `code` of a ChannelSearchRefusedError.
export type ChannelSearchRefusal = 'rate-limited' | 'unresponsive' | 'unsupported';

export type ChannelSearchBackOff = {
    reason: 'rate-limited' | 'unresponsive';
    attempts: number; // How often in a row the service rate-limited us or didn't respond
    until: number; // When (in ms since the epoch) we may query the service again
};

export type ChannelSearchOptions = {
    max?: number; // How many results to ask for in one page
    after?: string; // The `last` cursor of the previous page, to fetch the next one
    sort?: ChannelSearchSortKey; // Busiest channels first, or alphabetical by address
    service?: string; // JID of the search service, defaults to the muc_search_service setting
};

export type ChannelSearchItem = {
    jid: string; // The channel's address
    name?: string;
    description?: string;
    language?: string; // The channel's primary language, as an xml:lang code
    nusers?: number; // Number of occupants, possibly stale
    is_open?: boolean; // Whether the channel can be joined without extra credentials
    anonymity_mode?: string;
    service_type?: string; // e.g. "xep-0045"
};

export type ChannelSearchResult = {
    items: ChannelSearchItem[];
    last?: string; // Pass as `after` to fetch the next page. An empty page means there are no more.
};

// A groupchat's details, as given in its disco#info result (XEP-0045 §6.4)
export type MUCRoomInfo = {
    jid: string;
    desc?: string; // muc#roominfo_description
    occ?: string; // muc#roominfo_occupants
    hidden: boolean;
    membersonly: boolean;
    moderated: boolean;
    nonanonymous: boolean;
    open: boolean;
    passwordprotected: boolean;
    persistent: boolean;
    publicroom: boolean;
    semianonymous: boolean;
    temporary: boolean;
    unmoderated: boolean;
};
