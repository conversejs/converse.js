export type Invite = {
    token: string; // The invite code (XEP-0445)
    domain?: string; // The server it's from. Without it, the user chooses one
    username?: string; // The username it was made for, which the user can't change
};

export type XMPPProvider = {
    jid: string;
    category: string;
    ratingXmppComplianceTester?: number;
    freeOfCharge?: boolean;
    inBandRegistration?: boolean;
    registrationWebPage?: { [key: string]: string };
    professionalHosting?: boolean;
    serverLocations?: string[];
    since?: string;
    serverSoftwareName?: string;
    organization?: string;
    passwordReset?: { [key: string]: string };
    legalNotice?: { [key: string]: string };
    maximumHttpFileUploadFileSize?: number;
    maximumHttpFileUploadStorageTime?: number;
    maximumMessageArchiveManagementStorageTime?: number;
};
