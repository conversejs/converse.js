import { Builder, Strophe } from 'strophe.js';
import { Collection, FetchOrCreateOptions, Model } from '@converse/skeletor';
import { getOpenPromise } from '@converse/openpromise';
import type { DebouncedFunc } from 'lodash-es';
import BaseMessage from './message';
import VCard from '../plugins/vcard/vcard';
import RosterContact from '../plugins/roster/contact';
import Profile from '../plugins/status/profile';
import { MUCMessageAttributes } from '../plugins/muc/types';
import { ANONYMOUS_RESET, SESSION_ENDED } from './constants.js';

// How to log in, see the `authentication` setting.
export type AuthenticationMethod = 'login' | 'prebind' | 'anonymous' | 'external';

// Why the session was cleared, as passed to listeners of the `clearSession` event.
export type ClearSessionReason = typeof SESSION_ENDED | typeof ANONYMOUS_RESET;

export type MessageAndStanza = {
    message: BaseMessage; // The message object from which the stanza is created and which gets persisted to storage.
    stanza: Builder; // The stanza that will be sent out, as a Strophe.Builder object.
};

// A promise that can be resolved or rejected from outside. `T` is what it
// resolves to, so `OpenPromise` (of `void`) is resolved without a value.
export type OpenPromise<T = void> = ReturnType<typeof getOpenPromise<T>>;

export type ReplaceableOpenPromise = OpenPromise<any> & {
    replace?: boolean;
};

export type ModelAttributes = Record<string, any>;

export type JIDModelAttributes = ModelAttributes & {
    jid: string;
};

export interface ModelOptions {
    collection?: Collection;
    parse?: boolean;
    unset?: boolean;
    silent?: boolean;
    fromStorage?: boolean;
}

// XEP-0059 Result Set Management
// ------------------------------

// XEP-0059 RSM Attributes that can be used to filter query results
// Specifying both "after" and "before" is undefined behavior.
export type RSMQueryOptions = {
    after?: string; // The XEP-0359 stanza ID *after* which messages should be returned. Implies forward paging.
    before?: string; // The XEP-0359 stanza ID *before* which messages should be returned. Implies backward paging.
    index?: number; // The index of the results page to return.
    max?: number; // The maximum number of items to return.
};

// Types for mixins.
// -----------------

// Represents the class that will be extended via a mixin.
export type Constructor<T = object> = new (...args: any[]) => T;

export type ModelExtender = Constructor<Model>;

// Each mixin declares the members it adds in an interface and returns
// `T & Constructor<Interface>`, so that the generated declarations name these
// types instead of inlining the whole base class. Member types mirror what the
// compiler infers from the mixin bodies.

// Added by ColorAwareModel.
export interface ColorAware {
    setColor(): Promise<void>;
    getIdentifier(): string;
    getColor(): Promise<string>;
    getAvatarStyle(append_style?: string): Promise<string>;
}

// Added by ModelWithVCard.
export interface VCardAware {
    _vcard: VCard | null;
    lazy_load_vcard: boolean;
    readonly vcard: VCard | null;
    getVCard(): Promise<VCard | null>;
}

// Added by ModelWithContact.
export interface ContactAware {
    contact: RosterContact | Profile | null;
    rosterContactAdded: OpenPromise;
    onClosedChanged: () => Promise<void>;
    updateContactUnreadCounter(): void;
    setModelContact(jid: string, options?: { create?: boolean }): Promise<void>;
}

// Added by ModelWithMessages.
export interface MessagesAware {
    disable_mam: boolean;
    notifications: Model;
    ui: Model;
    messages: any;
    msg_chain: any;
    chat_state_timeout: number;
    debouncedPruneHistory: DebouncedFunc<() => void>;
    initNotifications(): void;
    initUI(): void;
    getDisplayName(): string;
    canPostMessages(): boolean;
    createMessage(
        attrs: MessageAttributes | ErrorMessageAttributes | InfoMessageAttributes,
        options?: FetchOrCreateOptions,
    ): Promise<any>;
    getMessagesCacheKey(): string;
    getMessagesCollection(): any;
    getNotificationsText(): any;
    initMessages(): void;
    fetchMessages(): any;
    afterMessagesFetched(): void;
    onMessage(attrs_or_error: MessageAttributes | Error): Promise<void>;
    getUpdatedMessageAttributes(message: BaseMessage, attrs: MessageAttributes): Promise<object>;
    updateMessage(message: BaseMessage, attrs: MessageAttributes): Promise<void>;
    getCorrectedMessage(attrs: MessageAttributes | MUCMessageAttributes): BaseMessage | undefined;
    handleCorrection(attrs: MessageAttributes | MUCMessageAttributes): Promise<BaseMessage | void>;
    handleOriginalOfCorrection(attrs: MessageAttributes | MUCMessageAttributes): BaseMessage | undefined;
    queueMessage(attrs: MessageAttributes): any;
    getOutgoingMessageAttributes(attrs?: MessageAttributes): Promise<MessageAttributes>;
    getReferencedMessage(reply_to_id: string): BaseMessage | undefined;
    takeReplyAttributes(attrs?: MessageAttributes): Pick<MessageAttributes, 'reply_to_id' | 'reply_to'>;
    addReplyFallback(attrs: MessageAttributes): MessageAttributes;
    sendMessage(attrs?: any, options?: { replying_to?: BaseMessage; correcting?: BaseMessage }): Promise<BaseMessage>;
    canSendPendingMessages(): boolean;
    sendPendingMessages(): Promise<void>;
    discardIfUnsent(message: BaseMessage): boolean;
    retractOwnMessage(message: BaseMessage): void;
    sendPendingRetraction(message: BaseMessage): Promise<void>;
    sendFiles(files: File[] | FileList): Promise<BaseMessage[]>;
    setEditable(attrs: any, send_time: string): void;
    setChatState(state: string, options?: object): any;
    onMessageAdded(message: BaseMessage): void;
    onMessageUploadChanged(message: BaseMessage): Promise<void>;
    onMessageCorrecting(message: BaseMessage): void;
    onScrolledChanged(): void;
    pruneHistoryWhenScrolledDown(): void;
    shouldShowErrorMessage(attrs: MessageAttributes): Promise<boolean>;
    clearMessages(options?: { keep_pending?: boolean }): Promise<void>;
    editEarlierMessage(): void;
    editLaterMessage(): any;
    isChatMessage(message: BaseMessage): boolean;
    getOldestMessage(): BaseMessage;
    getMostRecentMessage(): BaseMessage;
    getMessageReferencedByError(attrs: object): any;
    findDanglingRetraction(attrs: object): BaseMessage | null;
    getDuplicateMessage(attrs: object): Promise<BaseMessage | undefined>;
    isCorrectionOf(attrs: object, message: BaseMessage): boolean;
    getOriginIdQueryAttrs(attrs: object): { origin_id: any; from: any };
    getStanzaIdQueryAttrs(attrs: object): object[];
    getMessageBodyQueryAttrs(attrs: object): { from: any; msgid: any };
    sendMarkerForMessage(msg: BaseMessage, type?: MessageMarkerType, force?: boolean): Promise<void>;
    handleUnreadMessage(message: BaseMessage): void;
    getErrorAttributesForMessage(message: BaseMessage, attrs: MessageAttributes): Promise<any>;
    handleErrorMessageStanza(stanza: Element): Promise<void>;
    incrementUnreadMsgsCounter(message: BaseMessage): void;
    clearUnreadMsgCounter(): void;
    handleRetraction(attrs: MessageAttributes): Promise<boolean>;
    handleReceipt(attrs: MessageAttributes): boolean;
    createMessageStanza(message: BaseMessage): Promise<any>;
    pruneHistory(): void;
    isScrolledUp(): any;
    isHidden(): boolean;
}

// strophe.js exports the `Strophe` object but not its classes, so the
// declaration emitter can't name `Strophe.Connection` when a class extends it.
// Casting the base class to this alias gives it a type that can be named.
export type StropheConnectionConstructor = new (
    ...args: ConstructorParameters<typeof Strophe.Connection>
) => InstanceType<typeof Strophe.Connection>;

type EncryptionPayloadAttrs = {
    key?: string;
    prekey?: boolean;
    device_id: string;
    payload?: string;
};

export type RetractionAttrs = {
    editable: boolean;
    is_tombstone?: boolean;
    retracted: string;
    retracted_id?: string; // ID of the message being retracted
    retraction_id?: string; // ID of the retraction message
};

export type EncryptionAttrs = {
    encrypted?: EncryptionPayloadAttrs; //  XEP-0384 encryption payload attributes
    is_encrypted: boolean;
    encryption_namespace: string;
};

export type XFormReportedField = {
    var: string;
    label: string;
};

export type XFormResultItemField = {
    var: string;
    value: string;
};

export type XFormOption = {
    value: string;
    label: string;
    selected: boolean;
    required: boolean;
};

export type XFormCaptchaURI = {
    type: string;
    data: string;
};

type XFormListTypes = 'list-single' | 'list-multi';
type XFormJIDTypes = 'jid-single' | 'jid-multi';
type XFormTextTypes = 'text-multi' | 'text-private' | 'text-single';
type XFormDateTypes = 'date' | 'datetime';
type XFormFieldTypes =
    | XFormListTypes
    | XFormJIDTypes
    | XFormTextTypes
    | XFormDateTypes
    | 'fixed'
    | 'boolean'
    | 'url'
    | 'hidden';

export type XFormField = {
    var: string;
    label: string;
    type?: XFormFieldTypes;
    text?: string;
    value?: string;
    values?: string[];
    required?: boolean;
    checked?: boolean;
    options?: XFormOption[];
    uri?: XFormCaptchaURI;
    readonly: boolean;
};

export type XFormResponseType = 'result' | 'form';

export type XForm = {
    type: XFormResponseType;
    title?: string;
    instructions?: string;
    reported?: XFormReportedField[];
    items?: XFormResultItemField[][];
    fields?: XFormField[];
};

// An object representing XEP-0372 reference data
export type XEP372Reference = {
    begin: number;
    end: number;
    type: string;
    value: string;
    uri: string;
};

export type ErrorExtra = Record<string, string>;

// https://datatracker.ietf.org/doc/html/rfc6120#section-8.3
export type ErrorName =
    | 'bad-request'
    | 'conflict'
    | 'feature-not-implemented'
    | 'forbidden'
    | 'gone'
    | 'internal-server-error'
    | 'item-not-found'
    | 'jid-malformed'
    | 'not-acceptable'
    | 'not-allowed'
    | 'not-authorized'
    | 'payment-required'
    | 'recipient-unavailable'
    | 'redirect'
    | 'registration-required'
    | 'remote-server-not-found'
    | 'remote-server-timeout'
    | 'resource-constraint'
    | 'service-unavailable'
    | 'subscription-required'
    | 'undefined-condition'
    | 'unexpected-request';

export type ErrorType = 'auth' | 'cancel' | 'continue' | 'modify' | 'wait';

// Represents a XEP-0372 reference
export type Reference = {
    begin: number;
    end: number;
    type: string;
    uri: string;
};

export type ErrorOrInfoMessageAttributes = {
    is_ephemeral?: boolean | number;
    message: string;
    reason?: string;
    time?: string;
};

export type ErrorMessageAttributes = ErrorOrInfoMessageAttributes & {
    chat_state?: boolean;
    retry_event_id?: string;
    type: 'error';
    upload?: 'failure'; // Set when the error stands in for a file which couldn't be uploaded
};

export type InfoMessageAttributes = ErrorOrInfoMessageAttributes & {
    type: 'info';
    code?: string;
};

/**
 * Error attributes received on an error message stanza
 */
export type MessageErrorAttributes = {
    is_error: boolean; // Whether an error was received for this message
    error: string; // The error name
    errors: { name: string; xmlns: string }[];
    error_condition: string; // The defined error condition
    error_text: string; // The error text received from the server
    error_type: string; // The type of error received from the server
    error_message?: string; // Why the message couldn't be processed here, such as a failure to decrypt it
};

export type MessageStanzaTypes = 'chat' | 'normal' | 'headline' | 'groupchat' | 'error';

export type MessageAttributes = EncryptionAttrs &
    MessageErrorAttributes & {
        body: string; // The contents of the <body> tag of the message stanza
        chat_state: string; // The XEP-0085 chat state notification contained in this message
        contact_jid: string; // The JID of the other person or entity
        editable: boolean; // Is this message editable via XEP-0308?
        edited: string; // An ISO8601 string recording the time that the message was edited per XEP-0308
        from: string; // The sender JID
        message?: string; // Used with info and error messages
        fullname: string; // The full name of the sender
        is_archived: boolean; //  Is this message from a XEP-0313 MAM archive?
        is_bot?: boolean; // Did the sender advertise the client/bot identity?
        is_carbon: boolean; // Is this message a XEP-0280 Carbon?
        is_delayed: boolean; // Was delivery of this message was delayed as per XEP-0203?
        is_encrypted: boolean; //  Is this message XEP-0384  encrypted?
        is_ephemeral: boolean | number;
        is_headline: boolean; // Is this a "headline" message?
        is_markable: boolean; // Can this message be marked with a XEP-0333 chat marker?
        is_marker: boolean; // Is this message a XEP-0333 Chat Marker?
        is_only_emojis: boolean; // Does the message body contain only emojis?
        is_spoiler: boolean; // Is this a XEP-0382 spoiler message?
        is_tombstone: boolean; // Is this a XEP-0424 tombstone?
        is_unstyled: boolean; // Whether XEP-0393 styling hints should be ignored
        is_valid_receipt_request: boolean; // Does this message request a XEP-0184 receipt (and is not from us or a carbon or archived message)
        marker: string; // The XEP-0333 Chat Marker value
        marker_id: string; // The `id` attribute of a XEP-0333 chat marker
        msgid: string; // The root `id` attribute of the stanza
        nick: string; // The roster nickname of the sender
        ogp_for_id?: string; // Used for Open Graph Metadata support for unfurls
        oob_desc: string; // The description of the XEP-0066 out of band data
        oob_url: string; // The URL of the XEP-0066 out of band data
        origin_id: string; // The XEP-0359 Origin ID
        plaintext: string; // The decrypted text of this message, in case it was encrypted.
        receipt_id: string; // The `id` attribute of a XEP-0184 <receipt> element
        received: string; // An ISO8601 string recording the time that the message was received
        references: Array<XEP372Reference>; // A list of objects representing XEP-0372 references
        replace_id: string; // The `id` attribute of a XEP-0308 <replace> element
        reply_to_id: string; // The `id` attribute of a XEP-0461 <reply> element (message being replied to)
        reply_to: string; // The `to` attribute of a XEP-0461 <reply> element (JID of the original message sender)
        fallback: Record<string, { start: number; end: number } | null>; // XEP-0428 fallback map keyed by feature namespace; ranged ({start,end}) for XEP-0461 replies, null for whole-body fallbacks (e.g. XEP-0444 reactions)
        retracted: string; // An ISO8601 string recording the time that the message was retracted
        retracted_id: string; // The `id` attribute of a XEP-424 <retracted> element
        retraction_pending?: boolean; // Our retraction was made without a session, and is sent once there is one
        send_status?: 'failed' | 'pending'; // Unset once sent. `failed` waits for the user to resend or discard it, `pending` was written without a session and is sent once there is one
        send_error_code?: string; // Why a `failed` message couldn't be sent
        sender: 'me' | 'them'; // Whether the message was sent by the current user or someone else
        spoiler_hint: string; //  The XEP-0382 spoiler hint
        stanza_id: string; // The XEP-0359 Stanza ID. Note: the key is actually `stanza_id ${by_jid}` and there can be multiple.
        correction_stanza_ids?: Record<string, string[]>; // The XEP-0359 Stanza IDs of the message's XEP-0308 corrections, keyed by the assigning JID
        correction_msgids?: string[]; // The `id` attributes of the message's XEP-0308 corrections
        mam_gap?: { before?: string; start?: string } | null; // The history right before the message, back to start (or without limit), not yet fetched from the archive. Paged from before, by default the message's archive id
        subject: string; // The <subject> element value
        thread: string; // The <thread> element value
        time: string; // The time (in ISO8601 format), either given by the XEP-0203 <delay> element, or of receipt.
        to: string; // The recipient JID
        type: MessageStanzaTypes; // The type of message
    };

export type FileUploadMessageAttributes = {
    body: string;
    message: string;
    oob_url: string;
    upload: 'success' | 'failure';
};

// XEP-0363 HTTP File Upload
// -------------------------

export type UploadService = {
    slot_request_url: string; // The upload component's JID, which slot requests are addressed to.
    max_file_size: number; // Maximum allowed size in bytes, or Infinity if the service advertises none.
};

export type UploadSlotHeader = {
    name: string; // Only Authorization and Expires are kept; Cookie cannot be set from JS.
    value: string;
};

// Where to PUT a file, which is all putFile needs.
export type UploadTarget = {
    put: string; // The URL to PUT the file to.
    headers?: UploadSlotHeader[]; // Headers the service wants on the PUT.
};

// A slot as granted by the service: a target, plus where the file will be readable.
export type UploadSlot = UploadTarget & {
    get: string; // The public URL the file is readable at once uploaded.
};

export type UploadedFile = {
    url: string; // The public GET URL of the uploaded file.
    name: string; // The original filename.
    type: string; // The file's MIME type.
    size: number; // The file's size in bytes.
};

export type MessageMarkerType = 'displayed' | 'received' | 'acknowledged';
export type ChatStateType = 'active' | 'composing' | 'paused' | 'inactive' | 'gone';

export type StorageKeys = {
    storage_key: string;
    fetched_flag_key: string;
};

// Common chatbox types
export type ChatBoxOrMUC = import('../plugins/chat/model.js').default | import('../plugins/muc/muc.js').default;

// The data of the `message` event for a one-on-one chat or a headlines feed
export type MessageEventData = {
    stanza: Element;
    attrs: MessageAttributes;
    chatbox?: import('../plugins/chat/model.js').default | import('../plugins/headlines/feed.js').default; // Absent for a bodyless message to an unopened chat, and a headline from someone we have another type of chat with
};

export type BaseMessageAttributes = ModelAttributes &
    Omit<MessageAttributes, 'type'> & {
        type: MessageStanzaTypes | 'info';
    };

// Why a registration failed:
// - captcha-required: the server wants a CAPTCHA solved (XEP-0158), which isn't attempted
// - closed: the form was closed, or its connection ended, so it can't be submitted
// - conflict: the account exists already
// - connection-failed: the server couldn't be reached, or closed the stream
// - fields-required: the server wants fields besides the username and password
// - invalid-token: the server didn't accept the invite token, or doesn't take tokens
// - no-service-url: no websocket or BOSH URL was given, and XEP-0156 found none
// - not-acceptable: the server didn't accept the username or password, such as a weak password
// - not-allowed: the server doesn't allow this registration
// - rate-limited: the server allows no more registrations from here for now
// - timeout: the server didn't answer in time
// - unsupported: the server doesn't support in-band registration
// - failed: any other error
export type RegistrationCondition =
    | 'captcha-required'
    | 'closed'
    | 'conflict'
    | 'connection-failed'
    | 'fields-required'
    | 'invalid-token'
    | 'no-service-url'
    | 'not-acceptable'
    | 'not-allowed'
    | 'rate-limited'
    | 'timeout'
    | 'unsupported'
    | 'failed';

// Something that someone else sent, which the user is asked about
export type Prompt = {
    from: string; // The bare JID of the sender, as vouched for by the server
    // Called when it's this one's turn. Returns the user's answer, or something falsy if they
    // declined, or if there was nothing or nobody to ask
    ask: () => Promise<any>;
    onAccepted: (answer: any) => Promise<void>; // The next one waits for this, but not for long
    onDone?: () => void; // Set by the queue
};
