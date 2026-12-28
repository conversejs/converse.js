/**
 * What the room methods need on top of headless's `api.rooms.config`,
 * `api.rooms.affiliations` and `api.rooms.exists`: checks of their
 * parameters, and the errors those turn into.
 * @module @converse/daemon/room-config
 */
import { api, converse, errors } from '@converse/headless';
import { ERRORS, RPCError } from './protocol.js';
import { conditionOf, isRefusal, saidIn } from './stanza-errors.js';

const { Strophe } = converse.env;

/** The affiliations a room keeps a list of. */
const AFFILIATION_LISTS = ['owner', 'admin', 'member', 'outcast'];

/**
 * Why a request about a room failed, as an RPCError: a stanza error from the
 * room, no answer, or settings that won't do. Any other error is passed on.
 * @param {unknown} e - What headless threw
 * @param {string} jid - The room
 * @param {string} doing - What we asked for, such as "configure it"
 * @param {'owner' | 'admin'} [required] - The lowest affiliation that may do that
 */
export function roomError(e, jid, doing, required = 'owner') {
    if (e instanceof errors.CodedError && e.code === 'invalid-room-settings') {
        // A RoomSettingsError
        const { problems, settings } = /** @type {{ problems: string[], settings: string[] }} */ (
            /** @type {unknown} */ (e)
        );
        return new RPCError(
            ERRORS.INVALID_PARAMS,
            `Nothing was changed: ${e.message}. This room's settings are: ${settings.join(', ')}.`,
            { problems, settings },
        );
    }
    if (e instanceof errors.TimeoutError) {
        return new RPCError(ERRORS.NOT_CONNECTED, `${jid} didn't answer when asked to ${doing}.`);
    }
    if (e instanceof errors.CodedError && e.code === 'not-connected') {
        return new RPCError(
            ERRORS.NOT_CONNECTED,
            `The daemon isn't connected to the server, so it couldn't ask ${jid} to ${doing}. Try again.`,
            { code: e.code, see: ['daemon.status'] },
        );
    }
    if (!(e instanceof errors.StanzaError)) return e;

    const condition = conditionOf(e);
    const said = saidIn(e);
    if (condition === 'item-not-found') {
        return new RPCError(ERRORS.NOT_FOUND, `There's no room ${jid}.${said}`, { condition });
    }
    if (isRefusal(e)) {
        const who = required === 'admin' ? 'an admin or owner' : 'an owner';
        return new RPCError(
            ERRORS.FORBIDDEN,
            `${jid} wouldn't let us ${doing} (${condition}): that takes ${who} of the room.${said}`,
            { condition },
        );
    }
    return new RPCError(ERRORS.INTERNAL_ERROR, `${jid} wouldn't let us ${doing} (${e.name}).${said}`, {
        condition,
    });
}

/**
 * Runs a request about a room, and throws why it failed as an RPCError.
 * @template T
 * @param {string} jid - The room
 * @param {string} doing - What we ask for, such as "configure it"
 * @param {() => Promise<T>} request
 * @param {'owner' | 'admin'} [required] - The lowest affiliation that may do that
 * @returns {Promise<T>}
 */
export async function askRoom(jid, doing, request, required) {
    try {
        return await request();
    } catch (e) {
        throw roomError(e, jid, doing, required);
    }
}

/**
 * Whether a room exists (see `api.rooms.exists`). An answer that says
 * nothing about the room, such as our server's own when it can't reach the
 * room's service, is thrown as an RPCError.
 * @param {string} jid
 * @returns {Promise<boolean>}
 */
export async function roomExists(jid) {
    try {
        return await api.rooms.exists(jid);
    } catch (e) {
        if (!(e instanceof errors.StanzaError)) throw roomError(e, jid, 'say whether it exists');

        const service = Strophe.getDomainFromJid(jid);
        throw new RPCError(
            ERRORS.NOT_FOUND,
            `There's no groupchat service we can reach at ${service} (${e.name}).${saidIn(e)}`,
            { condition: conditionOf(e) },
        );
    }
}

/**
 * Checks the affiliations asked for: JIDs by affiliation.
 * @param {unknown} raw
 * @returns {import('@converse/headless').AffiliationLists}
 */
export function parseAffiliations(raw) {
    if (raw === undefined) return {};
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new RPCError(
            ERRORS.INVALID_PARAMS,
            `"affiliations" must map affiliations (${AFFILIATION_LISTS.join(', ')}) to lists of JIDs.`,
        );
    }
    /** @type {Record<string, string[]>} */
    const lists = {};
    const seen = new Map();
    for (const [affiliation, jids] of Object.entries(raw)) {
        if (!AFFILIATION_LISTS.includes(affiliation)) {
            throw new RPCError(
                ERRORS.INVALID_PARAMS,
                `"affiliations" can have ${AFFILIATION_LISTS.join(', ')}, not "${affiliation}".`,
            );
        }
        if (!Array.isArray(jids)) {
            throw new RPCError(ERRORS.INVALID_PARAMS, `"affiliations.${affiliation}" must be a list of JIDs.`);
        }
        lists[affiliation] = [];
        for (const value of jids) {
            const jid = bareJID(value, `affiliations.${affiliation}`);
            if (seen.has(jid) && seen.get(jid) !== affiliation) {
                throw new RPCError(
                    ERRORS.INVALID_PARAMS,
                    `${jid} is listed as both ${seen.get(jid)} and ${affiliation}.`,
                );
            }
            // Listed twice, it's given its affiliation once.
            if (!seen.has(jid)) lists[affiliation].push(jid);
            seen.set(jid, affiliation);
        }
    }
    return lists;
}

/**
 * A JID from a list of them, as a bare JID in lower case.
 * @param {unknown} value
 * @param {string} where - The parameter that lists it
 * @returns {string}
 */
function bareJID(value, where) {
    const jid = typeof value === 'string' ? Strophe.getBareJidFromJid(value.trim()).toLowerCase() : '';
    if (!jid || !jid.includes('@') || /\s/.test(jid)) {
        throw new RPCError(
            ERRORS.INVALID_PARAMS,
            `"${where}" must list JIDs such as "juliet@capulet.lit", not ${JSON.stringify(value)}.`,
        );
    }
    return jid;
}

/**
 * Checks the JIDs whose ban is to be lifted. A JID can't be both unbanned and
 * listed as an outcast.
 * @param {unknown} raw
 * @param {import('@converse/headless').AffiliationLists} lists - The affiliations asked for, from {@link parseAffiliations}
 * @returns {string[]}
 */
export function parseUnban(raw, lists) {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw new RPCError(ERRORS.INVALID_PARAMS, '"unban" must be a list of JIDs.');
    return raw.map((value) => {
        const jid = bareJID(value, 'unban');
        if (lists.outcast?.includes(jid)) {
            throw new RPCError(ERRORS.INVALID_PARAMS, `${jid} is listed as an outcast, and to be unbanned.`);
        }
        return jid;
    });
}
