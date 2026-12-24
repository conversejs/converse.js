import type { XFormField } from '../../shared/types';

export type RegistrationOptions = {
    jid: string; // The bare JID to register
    password: string;
    token?: string; // An invite token (XEP-0445), for a server that only takes invited registrations
    service_url?: string; // The websocket or BOSH URL. Without it, the settings', then XEP-0156's
    timeout?: number; // Milliseconds to wait for each answer from the server
};

export type RegistrationFormOptions = {
    domain: string; // The server to register on
    token?: string; // An invite token (XEP-0445), for a server that only takes invited registrations
    service_url?: string; // The websocket or BOSH URL. Without it, the settings', then XEP-0156's
    timeout?: number; // Milliseconds to wait for each answer from the server
};

export type RegistrationSubmitOptions = {
    token?: string; // An invite token (XEP-0445), presented just before registering
};

export type RegistrationForm = {
    id: string; // What submit and close take
    domain: string;
    title?: string;
    instructions?: string;
    fields: XFormField[]; // As parsers.parseXForm gives them, without hidden fields: those are sent back as they came
    captcha: boolean; // Whether the form has a CAPTCHA (XEP-0158) for the user to solve
    invites: boolean; // Whether the server takes invite tokens (XEP-0445). It may not require one
    urls: string[]; // Where the server says to register instead, if it does (XEP-0066)
};

export type RegistrationResult = {
    jid: string; // The bare JID registered
};
