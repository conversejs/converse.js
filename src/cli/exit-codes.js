/**
 * converse's exit codes. They're part of its interface: scripts and agents
 * branch on them, so a code never changes meaning once released.
 */
export const EXIT = {
    OK: 0,
    ERROR: 1, // Anything not covered below, including bad usage
    TIMEOUT: 2, // A wait ended without a match
    NOT_FOUND: 3, // No such contact, conversation or message
    AMBIGUOUS: 4, // A name matched more than one contact or conversation
    REFUSED: 5, // Refused by send policy
    DRAFT: 6, // Queued as a draft for approval rather than sent
    DAEMON_UNAVAILABLE: 7, // No daemon running, and none could be started, or it went away
    PENDING: 8, // Accepted, but not sent yet: it goes out once the daemon is connected again
    NOT_JOINED: 9, // A send to a room the daemon isn't in
    FORBIDDEN: 10, // The room or server refused: that takes rights we don't have there, such as a room's owner has
    EXISTS: 11, // The account to register exists already
    NOT_REGISTERED: 12, // The server refused the registration, or wants what we can't give, such as a CAPTCHA
    INCOMPLETE: 13, // An export was written, but messages may be missing from it
};
