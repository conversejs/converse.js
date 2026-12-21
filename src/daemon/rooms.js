/**
 * The `rooms.*` methods: joining and leaving rooms, who is in them, and which
 * rooms a service hosts. A room's occupants all see us come and go, so
 * restricted access may join and leave only the rooms in "policy.rooms".
 *
 * The rooms the daemon is meant to be in are kept on disk, so that a restart
 * rejoins them, along with the rooms under "rooms" in the config. Leaving on
 * shutdown doesn't forget them: only `rooms.leave` does, and a room in the
 * config comes back on the next start.
 * @module @converse/daemon/rooms
 */
import { api, constants, converse, log } from '@converse/headless';
import { toRoomDTO } from './dto.js';
import { ERRORS, RPCError } from './protocol.js';
import { parseJID, resolveRoomJID } from './resolve.js';
import { askRoom, parseAffiliations, parseUnban, roomExists } from './room-config.js';
import { getRooms, requireConnected } from './session.js';
import { conditionOf } from './stanza-errors.js';
import { readStateFile, writeStateFile } from './state-file.js';

const { ROOMSTATUS } = converse;
const { AFFILIATIONS, PRES_SHOW_VALUES, ROLES } = constants;

/**
 * A value the room or an occupant sent, if it's one we expect, else the fallback.
 * The CLI shows these bare, so nothing else may get through.
 * @param {unknown} value
 * @param {string[]} allowed
 * @param {string} fallback
 * @returns {string}
 */
function oneOf(value, allowed, fallback) {
    return typeof value === 'string' && allowed.includes(value) ? value : fallback;
}

/** How long a join may take before we stop waiting for the room to confirm it. */
const JOIN_TIMEOUT = 20000;
/** How long a service may take to list its rooms. */
const DISCOVER_TIMEOUT = 10000;

/** Why a room turned a join down, by the status it left the room in. */
const REFUSALS = {
    [ROOMSTATUS.NICKNAME_REQUIRED]: 'the nickname is taken, or none was given',
    [ROOMSTATUS.PASSWORD_REQUIRED]: 'it needs a password, and the one under "rooms" in the config is missing or wrong',
    [ROOMSTATUS.BANNED]: 'we are banned from it',
    [ROOMSTATUS.DESTROYED]: 'it no longer exists',
};

/**
 * The rooms the daemon is meant to be in, and the nickname it uses in each.
 * @param {string} file
 */
export function createRoomStore(file) {
    /** @type {{ jid: string, nick: string }[]} */
    let rooms = readStateFile(file, { rooms: [] }, 'the joined rooms').rooms ?? [];
    const save = () => writeStateFile(file, { rooms });

    return {
        /** @returns {{ jid: string, nick: string }[]} */
        list: () => rooms.map((room) => ({ ...room })),

        /**
         * @param {string} jid
         * @returns {{ jid: string, nick: string }|undefined}
         */
        get(jid) {
            const room = rooms.find((room) => room.jid === jid);
            return room && { ...room };
        },

        /**
         * @param {string} jid
         * @param {string} nick
         */
        add(jid, nick) {
            rooms = [...rooms.filter((room) => room.jid !== jid), { jid, nick }];
            save();
        },

        /** @param {string} jid */
        remove(jid) {
            rooms = rooms.filter((room) => room.jid !== jid);
            save();
        },
    };
}

/**
 * The rooms the daemon is meant to be in: those a client joined, from the
 * store, and those under "rooms" in the config, which aren't stored, so that
 * taking one out of the config is enough to stop joining it. A config room
 * that is left stays out until the next start. Joining one under the default
 * nickname stores nothing, since the config already says to be in it, even
 * if the room gave us another nickname.
 * @param {ReturnType<typeof createRoomStore>} store
 * @param {string[]} configured - The rooms under "rooms" in the config
 * @param {string} nick - The nickname for the config's rooms
 */
export function withConfigRooms(store, configured, nick) {
    /** The config's rooms that were left since the daemon started. */
    const left = new Set();
    const fromConfig = (jid) => configured.includes(jid) && !left.has(jid) && { jid, nick };

    return {
        list: () => [
            ...store.list(),
            ...configured.filter((jid) => !store.get(jid)).flatMap((jid) => fromConfig(jid) || []),
        ],

        get: (jid) => store.get(jid) ?? (fromConfig(jid) || undefined),

        /**
         * @param {string} jid
         * @param {string} room_nick - The nickname we have there
         * @param {string} [asked] - The nickname that was asked for, if the room may have given us another
         */
        add(jid, room_nick, asked = room_nick) {
            left.delete(jid);
            if (configured.includes(jid) && asked === nick) store.remove(jid);
            else store.add(jid, room_nick);
        },

        remove(jid) {
            if (configured.includes(jid)) left.add(jid);
            store.remove(jid);
        },
    };
}

/**
 * The rooms a join is under way in, by JID. One left meanwhile is forgotten
 * once the join settles, by whatever made it: forgotten before, while headless
 * may still be sending the join, the join could reach the room after the
 * leave. Counted, since a client may join a room that is being rejoined. One
 * per daemon, so that a stopped daemon's joins don't count for the next.
 *
 * It also holds what a join that creates a room needs: the settings that
 * `rooms.create` asked for, and how configuring the room went, for the join
 * to report. A join that creates a room nobody gave settings for destroys it
 * again (see {@link configureCreated}).
 */
export function createJoins() {
    /** @type {Map<string, number>} */
    const counts = new Map();
    /**
     * The settings for each room that `rooms.create` is creating, by JID.
     * @type {Map<string, Record<string, unknown>>}
     */
    const settings = new Map();
    /**
     * How configuring each room a join of ours created went. Kept only while
     * the join is under way, so that a room headless created by itself, as a
     * rejoin after a reconnection may, isn't reported by a later join.
     * @type {WeakMap<import('@converse/headless').MUC, Promise<import('@converse/headless').RoomConfigurationChange>>}
     */
    const creations = new WeakMap();

    /**
     * Runs `join` with the room counted as being joined.
     * @template T
     * @param {string} jid
     * @param {() => Promise<T>} join
     * @returns {Promise<T>}
     */
    async function during(jid, join) {
        counts.set(jid, (counts.get(jid) ?? 0) + 1);
        try {
            return await join();
        } finally {
            const count = counts.get(jid) - 1;
            if (count) counts.set(jid, count);
            else counts.delete(jid);
        }
    }

    return {
        /** @param {string} jid */
        has: (jid) => counts.has(jid),

        during,

        /**
         * Runs `join`, as {@link during} does, for a room to be created with `asked`.
         * @template T
         * @param {string} jid
         * @param {Record<string, unknown>} asked - The room's settings
         * @param {() => Promise<T>} join
         * @returns {Promise<T>}
         */
        async creating(jid, asked, join) {
            settings.set(jid, asked);
            try {
                return await during(jid, join);
            } finally {
                settings.delete(jid);
            }
        },

        /**
         * The settings a room is being created with, if `rooms.create` is creating it.
         * @param {string} jid
         */
        settingsFor: (jid) => settings.get(jid),

        /**
         * Keeps how configuring a room our join created went, for the join to report.
         * @param {import('@converse/headless').MUC} room
         * @param {Promise<import('@converse/headless').RoomConfigurationChange>} creation
         */
        created(room, creation) {
            if (counts.has(room.get('jid'))) creations.set(room, creation);
        },

        /**
         * How configuring the room went, if a join of ours created it.
         * @param {import('@converse/headless').MUC} room
         */
        takeCreation(room) {
            const creation = creations.get(room);
            creations.delete(room);
            return creation;
        },
    };
}

/**
 * Configures a room our join just created, while the server keeps it locked,
 * with the settings `rooms.create` was given, or destroys it, if it wasn't
 * asked to create it or the settings won't do.
 * @param {import('@converse/headless').MUC} room
 * @param {Record<string, unknown>|undefined} settings - From `rooms.create`, if it's creating the room
 * @returns {Promise<import('@converse/headless').RoomConfigurationChange>} The form as it was sent, and what it changed
 */
async function configureCreated(room, settings) {
    const jid = room.get('jid');
    const destroy = () =>
        api.rooms
            .destroy(jid)
            .catch((e) => log.warn(`Couldn't destroy the room ${jid}: ${/** @type {Error} */ (e).message}`));
    if (!settings) {
        await destroy();
        throw missingRoom(jid);
    }
    try {
        // Submitted even if it changes nothing, since that's what unlocks the new room.
        return await askRoom(jid, 'configure it', () => api.rooms.config.set(jid, settings, { force: true }));
    } catch (e) {
        await destroy();
        throw e;
    }
}

/**
 * The error for joining a room that isn't there.
 * @param {string} jid
 * @param {string} [condition] - The stanza error condition that said so, if one did
 */
function missingRoom(jid, condition) {
    return new RPCError(
        ERRORS.NOT_FOUND,
        `There's no room ${jid}, and joining one doesn't create it. Create it with "rooms.create".`,
        { see: ['rooms.create'], missing: true, condition },
    );
}

/**
 * Enters a room with a nickname, and waits for the room to confirm it. Does
 * nothing if we're already in it. If the join created the room, it waits for
 * the room to be configured too.
 * @param {import('@converse/headless').MUC} room
 * @param {string} nick
 * @param {ReturnType<typeof createJoins>} [joining] - To report on a room the join created
 * @returns {Promise<import('@converse/headless').RoomConfigurationChange|undefined>} How the room was configured, if the join created it
 */
export async function enter(room, nick, joining) {
    // Headless joins a room as soon as it's got, so it may have created it already.
    const creation = joining?.takeCreation(room);
    if (creation) return creation;
    if (room.isEntered()) return;

    // What the room says when it turns us away, which an earlier refusal's mustn't pass for.
    room.session.save({ disconnection_message: undefined, disconnection_reason: undefined });

    if (room.session.get('connection_status') === ROOMSTATUS.OFFLINE) {
        // Loaded before connecting, for example by a resumed session, so
        // headless enters it once connected, however long that takes.
        await leftOffline(room);
    } else {
        await room.join(nick);
    }
    const status = await settledStatus(room);
    if (status === ROOMSTATUS.ENTERED) return joining?.takeCreation(room);

    const condition = room.session.get('error_condition');
    if (status === ROOMSTATUS.DISCONNECTED) {
        const why = room.session.get('disconnection_message');
        const reason = room.session.get('disconnection_reason');
        throw new RPCError(
            ERRORS.JOIN_REFUSED,
            `The room ${room.get('jid')} wouldn't let us in: ${why}${reason ? ` (${reason})` : ''}`,
            { condition },
        );
    }
    if (status !== null) {
        throw new RPCError(
            ERRORS.JOIN_REFUSED,
            `The room ${room.get('jid')} wouldn't let us in, because ${REFUSALS[status]}.`,
            { condition },
        );
    }
    throw new RPCError(
        ERRORS.NOT_CONNECTED,
        `The room ${room.get('jid')} didn't confirm the join within ${JOIN_TIMEOUT / 1000} seconds. ` +
            'It may still let us in, and the daemon will try it again after a restart, until you ' +
            'leave it. Check "daemon.status", then try again.',
        { see: ['daemon.status'] },
    );
}

/**
 * Waits for headless to start entering a room that was loaded before
 * connecting, or to let go of it, as it does when the session ends first.
 * @param {import('@converse/headless').MUC} room
 * @returns {Promise<void>}
 */
function leftOffline(room) {
    return new Promise((resolve, reject) => {
        const check = () => {
            if (room.session.get('connection_status') === ROOMSTATUS.OFFLINE) return;

            stop();
            resolve();
        };
        const onGone = () => {
            stop();
            reject(
                new RPCError(
                    ERRORS.NOT_CONNECTED,
                    `The session ended before we could join ${room.get('jid')}. Check "daemon.status", then try again.`,
                    { see: ['daemon.status'] },
                ),
            );
        };
        const stop = () => {
            room.session.off('change:connection_status', check);
            room.off('destroy remove', onGone);
        };
        room.session.on('change:connection_status', check);
        // Destroyed when the cache is cleared, and otherwise removed from the chats.
        room.on('destroy remove', onGone);
    });
}

/**
 * Waits for the room to let us in or turn us away. Headless also marks a room
 * disconnected on its way to joining it, as when it finds that a room loaded
 * offline has to be joined again, and when the connection drops. Only a room
 * that turns us away says why, so a disconnection with no message isn't one.
 * @param {import('@converse/headless').MUC} room
 * @returns {Promise<number|null>} The room's status then, or null if neither happened within {@link JOIN_TIMEOUT}
 */
function settledStatus(room) {
    return new Promise((resolve) => {
        const check = () => {
            const status = room.session.get('connection_status');
            const refused = status === ROOMSTATUS.DISCONNECTED && !!room.session.get('disconnection_message');
            if (status === ROOMSTATUS.ENTERED || refused || Object.hasOwn(REFUSALS, status)) {
                settle(status);
            }
        };
        const settle = (status) => {
            clearTimeout(timer);
            room.session.off('change:connection_status', check);
            resolve(status);
        };
        const timer = setTimeout(() => settle(null), JOIN_TIMEOUT);
        room.session.on('change:connection_status', check);
        check();
    });
}

/**
 * Leaves a room, and drops it from headless's own store, which otherwise
 * joins every room it holds as the daemon starts. Its messages are kept, as
 * the daemon starts headless with `muc_clear_messages_on_leave` off: those of
 * an OMEMO room couldn't be read again from the archive.
 * @param {import('@converse/headless').MUC} room
 */
function forget(room) {
    const jid = room.get('jid');
    const closed = room.close().finally(() => {
        if (forgetting.get(jid) === closed) forgetting.delete(jid);
    });
    forgetting.set(jid, closed);
    return closed;
}

/**
 * Forgets a room once a join of it has settled, without hiding why the join
 * failed, if it did, behind a failure to close the room.
 * @param {import('@converse/headless').MUC} room
 */
async function forgetAfterJoin(room) {
    try {
        await forget(room);
    } catch (e) {
        log.error(`Couldn't forget ${room.get('jid')}: ${/** @type {Error} */ (e).message}`);
    }
}

/**
 * The rooms being forgotten, by JID. Until one is closed, headless still holds
 * it, so a join made meanwhile would get the room that's being closed.
 * @type {Map<string, Promise<void>>}
 */
const forgetting = new Map();

/**
 * Gets a room, once any leave of it has finished closing it.
 * @param {string} jid
 * @param {Record<string, any>} [attrs]
 * @param {boolean} [create]
 * @returns {Promise<import('@converse/headless').MUC|undefined>}
 */
async function getRoom(jid, attrs, create) {
    await forgetting.get(jid)?.catch(() => {});
    return getRooms(jid, attrs, create);
}

/**
 * Has headless restore only the rooms the daemon is meant to be in, or is
 * joining. Headless keeps every room the daemon was in, and restores and
 * joins them when it starts, which would bring back a room that was taken
 * out of the config. Also has a join that creates a room configure it as
 * `rooms.create` asked, or else destroy it (see {@link configureCreated}).
 * To be called once headless is initialized, before logging in.
 * @param {ReturnType<typeof withConfigRooms>} store
 * @param {ReturnType<typeof createJoins>} joining
 */
export function limitRoomsTo(store, joining) {
    const { CHATROOMS_TYPE } = constants;
    const MUC = api.chatboxes.registry.get(CHATROOMS_TYPE);
    api.chatboxes.registry.add(
        CHATROOMS_TYPE,
        class extends MUC {
            /** @param {import('@converse/skeletor').ModelAttributes} attrs */
            static shouldCreate(attrs) {
                return super.shouldCreate(attrs) && (!!store.get(attrs.jid) || joining.has(attrs.jid));
            }

            /**
             * Our join created the room: configures it as `rooms.create` asked,
             * or destroys it. Headless waits for this, and has nothing to do with
             * a failure, which {@link enter} reports.
             */
            onCreated() {
                const room = /** @type {import('@converse/headless').MUC} */ (/** @type {unknown} */ (this));
                const creation = configureCreated(room, joining.settingsFor(room.get('jid')));
                joining.created(room, creation);
                return creation
                    .then(() => this.refreshDiscoInfo())
                    .then(
                        () => {},
                        () => {},
                    );
            }
        },
    );
}

/**
 * The attributes to get a room with: the nickname, and the room's password if
 * the config has one. The password is kept on the room, so that headless sends
 * it again when it rejoins by itself, after a reconnection. Without one, a
 * password kept from before is cleared, so that the room follows the config.
 * @param {Map<string, string>} passwords - Room passwords, by room JID
 * @param {string} jid
 * @param {string} nick
 */
function roomAttrs(passwords, jid, nick) {
    return { nick, password: passwords.get(jid) };
}

/**
 * Rejoins the rooms the daemon is meant to be in, all at once, so a room that
 * doesn't answer doesn't hold up the rest. Called once it has logged in. A
 * room that can't be rejoined is logged and left for another time.
 * @param {ReturnType<typeof withConfigRooms>} store
 * @param {Map<string, string>} passwords - Room passwords, by room JID
 * @param {ReturnType<typeof createJoins>} joining
 */
export async function rejoinRooms(store, passwords, joining) {
    // On a first start, the login hasn't connected yet, and looking a room up
    // before the conversations are loaded is refused rather than waited for.
    await api.waitUntil('chatBoxesFetched');
    await Promise.all(
        store.list().map(async ({ jid, nick }) => {
            try {
                let room;
                try {
                    // Counted from before the room is got, since headless joins it as soon as it's got.
                    await joining.during(jid, async () => {
                        room = await getRoom(jid, roomAttrs(passwords, jid, nick), true);
                        // A leave while we were getting the room means it's not to be rejoined.
                        if (store.get(jid)) await enter(room, nick, joining);
                    });
                } finally {
                    // A leave while the room was letting us in.
                    if (room && !store.get(jid)) await forgetAfterJoin(room);
                }
            } catch (e) {
                log.warn(`Couldn't rejoin ${jid}: ${/** @type {Error} */ (e).message}`);
            }
        }),
    );
}

/** @param {unknown} nick */
function checkNick(nick) {
    if (nick !== undefined && (typeof nick !== 'string' || !nick.trim())) {
        throw new RPCError(ERRORS.INVALID_PARAMS, '"nick" must be a nickname.');
    }
}

/**
 * @param {unknown} settings
 * @returns {Record<string, unknown>}
 */
function parseSettings(settings) {
    if (settings === undefined) return {};
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
        throw new RPCError(
            ERRORS.INVALID_PARAMS,
            '"settings" must map the names of room settings, such as "membersonly", to their values.',
        );
    }
    return /** @type {Record<string, unknown>} */ (settings);
}

/**
 * @param {Object} deps
 * @param {import('./types').Config} deps.config
 * @param {ReturnType<typeof import('./policy.js').createPolicy>} deps.policy
 * @param {ReturnType<typeof withConfigRooms>} deps.store
 * @param {Map<string, string>} deps.passwords - Room passwords, by room JID
 * @param {ReturnType<typeof createJoins>} deps.joining
 */
export function roomMethods({ config, policy, store, passwords, joining }) {
    /**
     * A password-protected room gets the password the config has for it,
     * unless the settings give one.
     * @param {string} jid
     * @param {Record<string, unknown>} settings
     */
    const withPassword = (jid, settings) => {
        const wants_password = [true, 1, '1', 'true'].includes(
            /** @type {any} */ (settings.passwordprotectedroom ?? settings['muc#roomconfig_passwordprotectedroom']),
        );
        const has_secret = 'roomsecret' in settings || 'muc#roomconfig_roomsecret' in settings;
        if (!wants_password || has_secret || !passwords.has(jid)) return settings;
        return { ...settings, roomsecret: passwords.get(jid) };
    };

    /**
     * Restricted access may join and leave only the rooms it's allowed to.
     * @param {import('./types').Client} client
     * @param {string} jid
     */
    const checkAccess = (client, jid) => {
        if (client.access === 'restricted' && !policy.roomAllowed(jid)) {
            throw new RPCError(
                ERRORS.ACCESS_DENIED,
                'Restricted access can only join or leave the rooms listed in "policy.rooms" ' +
                    `in ${config.paths.config}, ` +
                    `and ${jid} isn't one of them.`,
            );
        }
    };

    return {
        /**
         * Joins a room, and remembers it, so that a restart rejoins it. It's
         * remembered before the join is sent, so that a join the room confirms
         * late is still rejoined, and forgotten again only if the room turns
         * it down. Already in the room, the nickname stays the one we have.
         * @param {Object} params
         * @param {string} params.room - The room's JID
         * @param {string} [params.nick] - The nickname to use there. Defaults to the config's "nick".
         * @param {import('./types').Client} client
         * @returns {Promise<{ conversation: import('./types').ConversationDTO, nick: string }>}
         */
        async 'rooms.join'({ room, nick }, client) {
            const jid = parseJID(room, 'room');
            checkNick(nick);
            checkAccess(client, jid);
            requireConnected('nothing was done');

            const nickname = (nick ?? config.nick).trim();
            const existing = await getRoom(jid);
            // Getting a room we're in with a nickname would overwrite the one we have there.
            let model = existing?.isEntered() ? existing : undefined;
            if (!model) {
                // Looked for first, since joining a room that isn't there would create it.
                if (!(await roomExists(jid))) throw missingRoom(jid, 'item-not-found');

                const before = store.get(jid);
                store.add(jid, nickname);
                try {
                    // Counted from before the room is got, since headless joins it as soon as it's got,
                    // and the join may create it, if it's gone since we looked, which enter() reports.
                    await joining.during(jid, async () => {
                        model = await getRoom(jid, roomAttrs(passwords, jid, nickname), true);
                        return enter(model, nickname, joining);
                    });
                } catch (e) {
                    // Turned down, or there's no such room: either way there's nothing to rejoin.
                    const { code } = /** @type {import('./protocol.js').RPCError} */ (e);
                    if (code === ERRORS.JOIN_REFUSED || code === ERRORS.NOT_FOUND) {
                        if (before) store.add(before.jid, before.nick);
                        else store.remove(jid);
                    }
                    throw e;
                } finally {
                    // Turned down, or left while the room was letting us in, which is the last word.
                    if (model && !store.get(jid)) await forgetAfterJoin(model);
                }
                if (!store.get(jid)) {
                    throw new RPCError(ERRORS.NOT_FOUND, `${jid} was left while we were joining it.`);
                }
            }
            // The nickname we have there, which the room may have changed from the one asked for.
            const used = model.getOwnOccupant()?.get('nick') ?? model.get('nick') ?? nickname;
            store.add(jid, used, nickname);
            return { conversation: toRoomDTO(model), nick: used };
        },

        /**
         * Creates a room, configured as asked, and joins it, as `rooms.join`
         * does. A room that exists already is left as it is, whatever its
         * settings: change those with `rooms.configure`. Every setting is
         * checked against the room's form before it's sent, and if any won't
         * do, the new room is destroyed again.
         *
         * A password-protected room with no "roomsecret" in the settings gets
         * the password under "rooms" in the config, if it has one there.
         * @param {Object} params
         * @param {string} params.room - The room's JID
         * @param {string} [params.nick] - The nickname to use there. Defaults to the config's "nick".
         * @param {Record<string, unknown>} [params.settings] - The room's settings, by field name (see room-config.js)
         * @param {Record<string, string[]>} [params.affiliations] - JIDs to give each affiliation
         * @param {import('./types').Client} client
         * @returns {Promise<import('./types').RoomCreated>}
         */
        async 'rooms.create'({ room, nick, settings, affiliations }, client) {
            const jid = parseJID(room, 'room');
            checkNick(nick);
            const asked = withPassword(jid, parseSettings(settings));
            const lists = parseAffiliations(affiliations);
            checkAccess(client, jid);
            requireConnected('nothing was done');

            const existing = await getRoom(jid);
            if (existing?.isEntered() || (await roomExists(jid))) {
                return {
                    created: false,
                    conversation: existing ? toRoomDTO(existing) : { jid, type: 'groupchat', name: null },
                    nick: existing?.isEntered() ? existing.get('nick') : null,
                    settings: null,
                    affiliations: [],
                    kept: [],
                };
            }
            const nickname = (nick ?? config.nick).trim();
            const before = store.get(jid);
            store.add(jid, nickname);
            let model, filled;
            try {
                // Counted from before the room is got, since headless joins it as soon as it's got.
                filled = await joining.creating(jid, asked, async () => {
                    model = await getRoom(jid, roomAttrs(passwords, jid, nickname), true);
                    return enter(model, nickname, joining);
                });
            } catch (e) {
                if (before) store.add(before.jid, before.nick);
                else store.remove(jid);
                throw e;
            } finally {
                if (model && !store.get(jid)) await forgetAfterJoin(model);
            }
            const used = model.getOwnOccupant()?.get('nick') ?? model.get('nick') ?? nickname;
            store.add(jid, used, nickname);
            if (!filled) {
                // Created by someone else, between our look and our join.
                return {
                    created: false,
                    conversation: toRoomDTO(model),
                    nick: used,
                    settings: null,
                    affiliations: [],
                    kept: [],
                };
            }
            /** @type {import('@converse/headless').AffiliationGrants} */
            let granted = { granted: [], kept: [] };
            try {
                // Against the room's lists, which have us as its owner, so that a spec can't demote us.
                if (Object.keys(lists).length) {
                    granted = await askRoom(jid, 'change its affiliations', () =>
                        api.rooms.affiliations.grant(jid, lists),
                    );
                }
            } catch (e) {
                const error = /** @type {RPCError} */ (e);
                const code = typeof error.code === 'number' ? error.code : ERRORS.INTERNAL_ERROR;
                throw new RPCError(code, `Created ${jid}, but not its affiliations: ${error.message}`, {
                    ...(/** @type {object} */ (error.data) ?? {}),
                    created: true,
                });
            }
            return {
                created: true,
                conversation: toRoomDTO(model),
                nick: used,
                settings: filled.settings,
                affiliations: granted.granted,
                kept: granted.kept,
            };
        },

        /**
         * A room's settings and affiliation lists, as its owner sees them. We
         * needn't be in the room, but the room shows its settings only to its owners.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @returns {Promise<import('./types').RoomConfig>}
         */
        async 'rooms.config'({ room }) {
            const jid = await resolveRoomJID(room, 'room');
            requireConnected('nothing was read');
            const { fields, settings } = await askRoom(jid, 'read its settings', () => api.rooms.config.get(jid));
            return {
                room: jid,
                settings,
                affiliations: await askRoom(jid, 'list its affiliations', () => api.rooms.affiliations.fetch(jid)),
                fields: fields
                    .filter((f) => f.type !== 'fixed' && f.type !== 'hidden')
                    .map((f) => ({
                        name: f.name,
                        type: f.type,
                        label: f.label,
                        // A password is never shown, only whether there is one.
                        value:
                            f.type === 'text-private' ? (f.values.some(Boolean) ? '(hidden)' : null) : settings[f.name],
                        options: f.options,
                    })),
            };
        },

        /**
         * Changes a room's settings, and gives JIDs affiliations there. Only
         * what's asked for changes: the other settings stay as they are. A JID
         * may be promoted, but nobody is demoted, nobody with an affiliation is
         * banned, and a ban is lifted only for a JID in "unban", never because
         * the affiliations list a banned JID. Every setting is checked against
         * the room's form first, and if any won't do, nothing is changed.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @param {Record<string, unknown>} [params.settings]
         * @param {Record<string, string[]>} [params.affiliations]
         * @param {string[]} [params.unban] - Banned JIDs to give the affiliation they're listed under, or none
         * @param {boolean} [params.dry_run] - Say what would change, and change nothing
         * @returns {Promise<import('./types').RoomConfigured>}
         */
        async 'rooms.configure'({ room, settings, affiliations, unban, dry_run = false }) {
            const jid = await resolveRoomJID(room, 'room');
            const asked = withPassword(jid, parseSettings(settings));
            const lists = parseAffiliations(affiliations);
            const lifting = parseUnban(unban, lists);
            if (typeof dry_run !== 'boolean') throw new RPCError(ERRORS.INVALID_PARAMS, '"dry_run" must be a boolean.');
            requireConnected('nothing was changed');

            /** @param {boolean} dry */
            const configure = (dry) =>
                askRoom(jid, 'configure it', () => api.rooms.config.set(jid, asked, { dry_run: dry }));

            // The settings are checked first and changed last: a room that's
            // made members-only removes whoever isn't a member yet.
            if (!dry_run) await configure(true);
            const { granted, kept } =
                Object.keys(lists).length || lifting.length
                    ? await askRoom(jid, 'change its affiliations', () =>
                          api.rooms.affiliations.grant(jid, lists, { dry_run, unban: lifting }),
                      )
                    : { granted: [], kept: [] };
            const { changes } = await configure(dry_run);
            return { room: jid, dry_run, changes, affiliations: granted, kept };
        },

        /**
         * Destroys a room we own (XEP-0045 § 10.9), and forgets it, so that a
         * restart doesn't try to rejoin it. Its occupants are told, with the
         * reason, if given. We needn't be in it.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @param {string} [params.reason] - Why it's destroyed
         * @returns {Promise<{ room: string }>}
         */
        async 'rooms.destroy'({ room, reason }) {
            const jid = await resolveRoomJID(room, 'room');
            if (reason !== undefined && typeof reason !== 'string') {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"reason" must be a string.');
            }
            requireConnected('nothing was destroyed');
            await askRoom(jid, 'destroy it', () => api.rooms.destroy(jid, { reason: reason?.trim() || undefined }));
            store.remove(jid);
            const model = await getRoom(jid);
            if (model && !joining.has(jid)) await forgetAfterJoin(model);
            return { room: jid };
        },

        /**
         * Leaves a room, and forgets it, so that a restart doesn't rejoin it.
         * A room we're meant to be in but aren't, because it wouldn't let us
         * back in or we haven't rejoined it yet, is forgotten all the same.
         * A room under "rooms" in the config is left only until the next start.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @param {import('./types').Client} client
         * @returns {Promise<{ conversation: import('./types').ConversationDTO, was_in: boolean }>}
         */
        async 'rooms.leave'({ room }, client) {
            const jid = await resolveRoomJID(room, 'room');
            checkAccess(client, jid);
            const model = await getRoom(jid);
            const entered = model?.isEntered() ?? false;
            if (!entered && !store.get(jid)) {
                throw new RPCError(ERRORS.NOT_FOUND, `We aren't in ${jid}, so there is nothing to leave.`);
            }
            store.remove(jid);
            // A join under way forgets the room once it settles.
            if (model && !joining.has(jid)) await forget(model);
            return {
                conversation: model ? toRoomDTO(model) : { jid, type: 'groupchat', name: null },
                was_in: entered,
            };
        },

        /**
         * Invites someone to a room we're in, with a direct invitation
         * (XEP-0249), which their client can offer to join. In a members-only
         * room they're made a member first, so they can.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @param {string} params.jid - Whom to invite
         * @param {string} [params.reason] - Why, shown with the invitation
         * @returns {Promise<{ room: string, jid: string }>}
         */
        async 'rooms.invite'({ room, jid, reason }) {
            const room_jid = await resolveRoomJID(room, 'room');
            const invitee = parseJID(jid, 'jid');
            if (reason !== undefined && typeof reason !== 'string') {
                throw new RPCError(ERRORS.INVALID_PARAMS, '"reason" must be a string.');
            }
            requireConnected('nobody was invited');
            const model = await getRooms(room_jid);
            if (!model?.isEntered()) {
                throw new RPCError(ERRORS.NOT_FOUND, `We aren't in ${room_jid}, so we can't invite anyone to it.`);
            }
            model.directInvite(invitee, reason?.trim() || undefined);
            return { room: room_jid, jid: invitee };
        },

        /**
         * Who is in a room we're in, by nickname, with each one's presence and status message there.
         * A JID is shown only where the room reveals it.
         * @param {Object} params
         * @param {string} params.room - The room's JID, or the name of one we know
         * @returns {Promise<{ occupants: import('./types').OccupantDTO[] }>}
         */
        async 'rooms.occupants'({ room }) {
            const jid = await resolveRoomJID(room, 'room');
            const model = await getRooms(jid);
            if (!model?.isEntered()) {
                throw new RPCError(ERRORS.NOT_FOUND, `We aren't in ${jid}, so we can't see who is in it.`);
            }
            // A members-only room also lists its absent members, who have no nickname there.
            const present = model.occupants.models.filter((occupant) => occupant.get('presence') === 'online');
            const occupants = present.map((occupant) => ({
                nick: occupant.get('nick'),
                jid: occupant.get('jid') ?? null,
                presence: oneOf(occupant.get('show'), PRES_SHOW_VALUES, 'online'),
                status: occupant.get('status') || null,
                role: oneOf(occupant.get('role'), ROLES, 'none'),
                affiliation: oneOf(occupant.get('affiliation'), AFFILIATIONS, 'none'),
            }));
            occupants.sort((a, b) => a.nick.localeCompare(b.nick));
            return { occupants };
        },

        /**
         * The rooms a MUC service hosts. Listing them doesn't join any.
         * @param {Object} params
         * @param {string} params.service - The service's domain, such as "conference.capulet.lit"
         * @returns {Promise<{ rooms: import('./types').RoomListing[] }>}
         */
        async 'rooms.discover'({ service }) {
            if (typeof service !== 'string' || !/^[^\s@/]+$/.test(service.trim())) {
                throw new RPCError(
                    ERRORS.INVALID_PARAMS,
                    '"service" must be the domain of a MUC service, such as "conference.capulet.lit".',
                );
            }
            requireConnected('nothing was done');
            try {
                return { rooms: await api.rooms.discover(service.trim(), { timeout: DISCOVER_TIMEOUT }) };
            } catch (e) {
                throw new RPCError(
                    ERRORS.INTERNAL_ERROR,
                    `${service.trim()} didn't list its rooms. Check the service's domain, then try again.`,
                    { cause: /** @type {Error|null} */ (e)?.message, condition: conditionOf(e) },
                );
            }
        },
    };
}
