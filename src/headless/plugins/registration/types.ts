export type RegistrationOptions = {
    jid: string; // The bare JID to register
    password: string;
    token?: string; // An invite token (XEP-0445), for a server that only takes invited registrations
    service_url?: string; // The websocket or BOSH URL. Without it, the settings', then XEP-0156's
    timeout?: number; // Milliseconds to wait for each answer from the server
};

export type RegistrationResult = {
    jid: string; // The bare JID registered
};
