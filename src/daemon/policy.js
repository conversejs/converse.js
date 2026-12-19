/**
 * The send policy a restricted connection is held to: where a send may go,
 * and how fast. The daemon applies it to every restricted send. Full access is
 * the user's own, so it isn't policed.
 *
 * A send goes one of three ways. Direct: the account sends it itself. Draft:
 * its text goes to the owner, who sends it or doesn't, or in "as_user" mode it's
 * held until the user approves it. Refused: the policy doesn't let it through
 * at all. The mode and the target decide which, and the rate limits count
 * direct sends and drafts alike.
 *
 * A room is stricter than a contact. It has its own allowlist, which is empty
 * by default, and its own limit, since one message reaches everyone in the room.
 * @module @converse/daemon/policy
 */

/**
 * @param {import('./types').Config} config
 * @param {Object} [options]
 * @param {() => number} [options.now] - Milliseconds since the epoch
 */
export function createPolicy({ mode, owner, policy, paths }, { now = () => Date.now() } = {}) {
    const { allow, direct, rooms, rate_limit } = policy;
    const window_ms = rate_limit.window * 1000;
    /** @type {number[]} When each send went through in the last window */
    let overall = [];
    /** @type {Map<string, number[]>} */
    const per_target = new Map();

    /**
     * The limit each kind of target is held to, and the rule that names it.
     * @type {Record<'contact'|'room', { max: number, key: string, rule: import('./types').PolicyRule }>}
     */
    const limits = {
        contact: {
            max: rate_limit.per_conversation,
            key: 'policy.rate_limit.per_conversation',
            rule: 'rate_conversation',
        },
        room: { max: rate_limit.per_room, key: 'policy.rate_limit.per_room', rule: 'rate_room' },
    };

    /**
     * Drops the sends that have left the window.
     * @param {number[]} sends
     * @param {number} t
     */
    const recent = (sends, t) => sends.filter((sent) => sent > t - window_ms);

    /**
     * The route a send to a contact or a room takes in this mode, if the
     * allowlists let it through at all.
     * @param {string} jid
     * @param {boolean} room
     * @returns {{ allowed: true, route: import('./types').Route, kind: 'contact'|'room' } | import('./types').Refusal}
     */
    function routeOf(jid, room) {
        if (room) {
            if (!roomListed(rooms, jid)) {
                return refused(
                    'room_allowlist',
                    `Restricted sends are only drafted for the JIDs listed in "policy.rooms" in ${paths.config}, ` +
                        `and ${jid} isn't one of them.`,
                );
            }
            return { allowed: true, route: mode === 'bot' ? 'direct' : 'draft', kind: 'room' };
        }
        // Acting as the user, nothing goes out until the user approves it, so nothing is direct.
        if (jid === owner && mode !== 'as_user') return { allowed: true, route: 'direct', kind: 'contact' };
        if (mode === 'bot' && direct.includes(jid)) return { allowed: true, route: 'direct', kind: 'contact' };
        if (allow.includes(jid)) return { allowed: true, route: 'draft', kind: 'contact' };
        return refused(
            'allowlist',
            `Restricted sends are only drafted for the JIDs listed in "policy.allow" in ${paths.config}, ` +
                `and ${jid} isn't one of them.`,
        );
    }

    return {
        /**
         * Decides how a restricted send to a contact or a room goes: direct,
         * as a draft, or refused. A send that passes the allowlist counts toward
         * the rate limits whichever route it takes, and whatever happens to it
         * afterwards, so a failed send can't be retried for free.
         * @param {string} jid - The bare JID of the recipient, or of the room
         * @param {Object} [target]
         * @param {boolean} [target.room] - Whether the JID is a room
         * @returns {import('./types').Verdict}
         */
        admit(jid, { room = false } = {}) {
            return decide(jid, room, true);
        },

        /** Check the current policy without reserving rate-limit capacity. */
        check(jid, { room = false } = {}) {
            return decide(jid, room, false);
        },

        /**
         * Whether restricted access may join or leave a room: only the rooms
         * listed in "policy.rooms".
         * @param {string} jid - The bare JID of the room
         */
        roomAllowed(jid) {
            return roomListed(rooms, jid);
        },
    };

    /**
     * @param {string} jid
     * @param {boolean} room
     * @param {boolean} consume
     * @returns {import('./types').Verdict}
     */
    function decide(jid, room, consume) {
        const verdict = routeOf(jid, room);
        if (!verdict.allowed) return verdict;

        const t = now();
        overall = recent(overall, t);
        const target = recent(per_target.get(jid) ?? [], t);
        const limit = limits[verdict.kind];
        if (target.length >= limit.max) {
            return refused(
                limit.rule,
                `Too many messages to ${jid} in the last ${rate_limit.window}s (the limit is ` +
                    `${limit.max}). Wait before sending again, or raise "${limit.key}" in ${paths.config}.`,
                { transient: true },
            );
        }
        if (overall.length >= rate_limit.overall) {
            return refused(
                'rate_overall',
                `Too many messages in the last ${rate_limit.window}s across all conversations (the limit is ` +
                    `${rate_limit.overall}). Wait before sending again, or raise ` +
                    `"policy.rate_limit.overall" in ${paths.config}.`,
                { transient: true },
            );
        }

        if (consume) {
            overall.push(t);
            per_target.set(jid, [...target, t]);
        }
        return { allowed: true, route: verdict.route };
    }
}

/**
 * Whether "policy.rooms" lists a room. An entry whose name ends in "*", such
 * as agents-*@conference.example.org, lists every room on that service whose
 * name starts with what comes before it, for rooms made as they are needed.
 * @param {string[]} rooms - The entries, trimmed and in lower case
 * @param {string} jid - The bare JID of the room
 */
export function roomListed(rooms, jid) {
    const room = jid.toLowerCase();
    return rooms.some((entry) => {
        const [name, service] = entry.split('@');
        if (!name.endsWith('*')) return entry === room;
        const at = room.lastIndexOf('@');
        return room.slice(at + 1) === service && room.slice(0, at).startsWith(name.slice(0, -1));
    });
}

/**
 * @param {import('./types').PolicyRule} rule - Names the rule that refused the send
 * @param {string} message - What to do about it
 * @param {Object} [options]
 * @param {boolean} [options.transient=false] - Whether the same send is let through later
 * @returns {import('./types').Refusal}
 */
function refused(rule, message, { transient = false } = {}) {
    return { allowed: false, rule, message, transient };
}
