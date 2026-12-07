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

// A field of a registration form, as plain data. Hidden fields aren't listed: they're sent back as they came.
export type RegistrationField = {
    var: string; // Its name, which submit takes its value by
    type: string; // The data form field type (XEP-0004), such as "text-single", "text-private" or "fixed"
    required: boolean;
    label?: string;
    desc?: string;
    value?: string; // Its value, if the server gave one
    values?: string[]; // Its values, if the server gave several
    options?: { label?: string; value: string }[];
    media?: { type?: string; uri: string }[]; // Such as a CAPTCHA image (XEP-0221), as a data: URI when the form carried it
};

export type RegistrationForm = {
    id: string; // What submit and close take
    domain: string;
    title?: string;
    instructions?: string;
    fields: RegistrationField[];
    captcha: boolean; // Whether the form has a CAPTCHA (XEP-0158) for the user to solve
    urls: string[]; // Where the server says to register instead, if it does (XEP-0066)
};

export type RegistrationResult = {
    jid: string; // The bare JID registered
};
