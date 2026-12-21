export type InviteOptions = {
    username?: string; // The username to reserve. Without it, whoever uses the invite picks one
};

export type Invite = {
    uri: string; // The xmpp: URI to give to whoever is invited
    token: string; // The URI's token, which api.account.register takes
    jid: string | null; // The JID reserved for the account, if the server reserved one
    landing_url: string | null; // A web page about the invite, if the server has one
    expires: string | null; // When the invite expires (XEP-0082), if the server says
};
