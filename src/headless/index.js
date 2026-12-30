import log from '@converse/log';
import { _converse, api, constants as shared_constants, i18n, parsers } from './shared/index.js';
import u from './utils/index.js';
import converse from './shared/api/public.js';

export { Collection, EventEmitter, Model, createSignals } from '@converse/skeletor';
export { Builder, Stanza } from 'strophe.js';

import BaseMessage from './shared/message.js';
export { BaseMessage };

import ModelWithMessages from './shared/model-with-messages.js';
export { ModelWithMessages };

export { uploadFile, getUploadService } from './shared/http-upload.js'; // XEP-0363 HTTP File Upload

// START: Removable components
// ---------------------------
// The following components may be removed if they're not needed.
export { EmojiPicker } from './plugins/emoji/index.js';
export { Bookmark, Bookmarks } from './plugins/bookmarks/index.js'; // XEP-0199 XMPP Ping
import './plugins/blocklist/index.js';
import './plugins/bosh/index.js'; // XEP-0206 BOSH
import './plugins/browser-credentials/index.js'; // Credential Management API
import './plugins/caps/index.js'; // XEP-0115 Entity Capabilities
export { ChatBox, Message, Messages } from './plugins/chat/index.js'; // RFC-6121 Instant messaging
import './plugins/chatboxes/index.js';
import './plugins/disco/index.js'; // XEP-0030 Service discovery
import './plugins/adhoc/index.js'; // XEP-0050 Ad Hoc Commands
import './plugins/headlines/index.js'; // Support for headline messages
import './plugins/invites/index.js'; // XEP-0401 Ad-hoc Account Invitation Generation
export { Call, Calls } from './plugins/jingle/index.js'; // XEP-0166 Jingle (RTP sessions)
export { Device, Devices, DeviceList, DeviceLists } from './plugins/omemo/index.js'; // Support for headline messages

// XEP-0313 Message Archive Management
export { MAMPlaceholderMessage } from './plugins/mam/index.js';

// XEP-0045 Multi-user chat
export { MUCMessage, MUCMessages, MUC, MUCOccupant, MUCOccupants } from './plugins/muc/index.js';

import './plugins/ping/index.js'; // XEP-0199 XMPP Ping
import './plugins/pubsub/index.js'; // XEP-0060 Pubsub
import './plugins/push/index.js'; // XEP-0357 Push Notifications
import './plugins/time/index.js'; // XEP-0202 Entity Time
export {
    MicroblogProfile,
    PubSubFeed,
    PubSubFeeds,
    PubSubMessage,
    PubSubMessages,
    buildCommentTree,
    computeThreadCounts,
    getAncestors,
} from './plugins/microblog/index.js'; // XEP-0277 Microblogging
import './plugins/reactions/index.js'; // XEP-0444 Message Reactions
import './plugins/registration/index.js'; // XEP-0077 In-Band Registration
import './plugins/version/index.js'; // XEP-0092 Software Version

// RFC-6121 Contacts Roster
export { RosterContact, RosterContacts, RosterFilter, Presence, Presences } from './plugins/roster/index.js';

import './plugins/shared-worker/index.js'; // Connection shared by tabs
import './plugins/smacks/index.js'; // XEP-0198 Stream Management
export { Profile } from './plugins/status/index.js';
export { VCard, VCards } from './plugins/vcard/index.js'; // XEP-0054 VCard-temp
// ---------------------------
// END: Removable components

import * as omemo_constants from './plugins/omemo/constants.js';
import * as muc_constants from './plugins/muc/constants.js';
import * as jingle_constants from './plugins/jingle/constants.js';
/** @type {typeof shared_constants & typeof muc_constants & typeof omemo_constants & typeof jingle_constants} */
const constants = Object.assign({}, shared_constants, muc_constants, omemo_constants, jingle_constants);

Object.assign(_converse.constants, constants);

import * as errors from './shared/errors.js';
import * as schemas from './shared/settings/schema-helpers.js'; // For the `schemas` option of api.settings.extend
export { api, converse, _converse, i18n, log, u, constants, parsers, errors, schemas };

// Types for plugins and the UI. The package publishes a single bundled
// declaration file, so these have to be reachable from the entry point.
/**
 * @typedef {import('./shared/_converse.js').ConversePrivateGlobal} ConversePrivateGlobal
 * @typedef {import('./shared/api/types').AttachSessionPayload} AttachSessionPayload
 * @typedef {import('./shared/chatbox.js').default} ChatBoxBase
 * @typedef {import('./shared/types').ChatBoxOrMUC} ChatBoxOrMUC
 * @typedef {import('./shared/types').ClearSessionReason} ClearSessionReason
 * @typedef {import('./shared/types').MessageAttributes} MessageAttributes
 * @typedef {import('./shared/types').MessageEventData} MessageEventData
 * @typedef {import('./shared/types').XFormField} XFormField
 * @typedef {import('./shared/settings/types').StandardOptions} StandardOptions
 * @typedef {import('./shared/settings/types').StandardResult} StandardResult
 * @typedef {import('./shared/settings/types').StandardSchemaV1} StandardSchemaV1
 * @typedef {import('./plugins/muc/types').MUCInvitation} MUCInvitation
 * @typedef {import('./plugins/roster/types').ContactPresenceEventData} ContactPresenceEventData
 * @typedef {import('./plugins/roster/types').RosterSuggestion} RosterSuggestion
 * @typedef {import('./utils/types').CredentialsHookPayload} CredentialsHookPayload
 * @typedef {import('./utils/types').MediaURLMetadata} MediaURLMetadata
 * @typedef {import('./utils/types').UnattendedLoginPayload} UnattendedLoginPayload
 * @typedef {import('./plugins/adhoc/types').AdHocCommand} AdHocCommand
 * @typedef {import('./plugins/adhoc/types').AdHocCommandAction} AdHocCommandAction
 * @typedef {import('./plugins/adhoc/types').AdHocCommandNoteType} AdHocCommandNoteType
 * @typedef {import('./plugins/adhoc/types').AdHocCommandResult} AdHocCommandResult
 * @typedef {import('./plugins/disco/entity.js').default} DiscoEntity
 * @typedef {import('./plugins/headlines/feed.js').default} HeadlinesFeed
 * @typedef {import('./plugins/invites/types').Invite} Invite
 * @typedef {import('./plugins/muc/types').ChannelSearchItem} ChannelSearchItem
 * @typedef {import('./plugins/muc/types').MEPMessageAttributes} MEPMessageAttributes
 * @typedef {import('./plugins/muc/types').MUCMessageAttributes} MUCMessageAttributes
 * @typedef {import('./plugins/muc/types').MUCMessageEventData} MUCMessageEventData
 * @typedef {import('./plugins/muc/types').MUCRoomInfo} MUCRoomInfo
 * @typedef {import('./plugins/muc/types').MUCAffiliation} MUCAffiliation
 * @typedef {import('./plugins/muc/types').NonOutcastAffiliation} NonOutcastAffiliation
 * @typedef {import('./plugins/muc/types').AffiliationGrant} AffiliationGrant
 * @typedef {import('./plugins/muc/types').AffiliationGrants} AffiliationGrants
 * @typedef {import('./plugins/muc/types').AffiliationKept} AffiliationKept
 * @typedef {import('./plugins/muc/types').AffiliationLists} AffiliationLists
 * @typedef {import('./plugins/muc/types').RoomConfigField} RoomConfigField
 * @typedef {import('./plugins/muc/types').RoomConfiguration} RoomConfiguration
 * @typedef {import('./plugins/muc/types').RoomConfigurationChange} RoomConfigurationChange
 * @typedef {import('./plugins/muc/types').RoomSetting} RoomSetting
 * @typedef {import('./plugins/muc/types').RoomSettingChange} RoomSettingChange
 * @typedef {import('./plugins/omemo/types').DeviceTrust} DeviceTrust
 * @typedef {import('./plugins/omemo/types').OMEMOVersion} OMEMOVersion
 * @typedef {import('./shared/types').RegistrationCondition} RegistrationCondition
 * @typedef {import('./plugins/registration/types').RegistrationForm} RegistrationForm
 * @typedef {import('./plugins/registration/types').RegistrationFormOptions} RegistrationFormOptions
 * @typedef {import('./plugins/registration/types').RegistrationOptions} RegistrationOptions
 * @typedef {import('./plugins/registration/types').RegistrationResult} RegistrationResult
 * @typedef {import('./shared/types').OpenPromise} OpenPromise
 * @typedef {import('./plugins/time/types').ContactTime} ContactTime
 * @typedef {import('./plugins/vcard/types').VCardData} VCardData
 * @typedef {import('./plugins/version/types').SoftwareVersion} SoftwareVersion
 */

globalThis['converse'] = converse;

export default converse;
