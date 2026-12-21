import { XForm } from '../../shared/types';

export type AdHocCommand = {
    action: string;
    node: string;
    sessionid: string;
    status: string;
};

export type AdHocCommandNoteType = 'info' | 'warn' | 'error';

export type AdHocCommandResultNote = {
    text: string;
    type: AdHocCommandNoteType;
};

export type AdHocCommandAttrs = {
    sessionid: string;
    status?: string; // 'executing', 'completed' or 'canceled', or 'error' if it failed. Only from runCommand
    actions?: string[];
    note?: AdHocCommandResultNote;
    error?: Error; // Why runCommand failed: a StanzaError, or a TimeoutError
};

export type AdHocCommandResult = XForm & AdHocCommandAttrs;

export type AdHocCommandAction = 'execute' | 'cancel' | 'prev' | 'next' | 'complete';
