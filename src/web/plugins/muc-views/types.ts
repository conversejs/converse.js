import type { ChannelSearchItem } from '@converse/headless';
import { AutoCompleteData } from 'shared/autocomplete/types';

export type MUCInvitationObj = {
    contact: string | null; // Null if the groupchat doesn't reveal who sent the invitation
    jid: string;
    reason: string | null;
    mediated: boolean; // Sent through the groupchat, whose word it is that `contact` sent it
};

export type Role = 'moderator' | 'participant' | 'visitor';

export type Affiliation = 'owner' | 'admin' | 'outcast';

// A groupchat found by searching, as an autocomplete suggestion
export type RoomData = AutoCompleteData<ChannelSearchItem>;
