import log from '@converse/log';
import _converse from './_converse.js';
import api from './api/index.js';
import { waitAtMost } from '../utils/promise.js';

// How many prompts from strangers may wait for their turn.
const MAX_WAITING_STRANGERS = 10;
const MAX_WAITING_PER_STRANGER = 3;

// How long the next prompt waits for what was accepted to be done, in milliseconds. If the
// connection drops, that may never be.
const ACCEPTED_TIMEOUT = 5000;

/**
 * What the user was and will be asked in a session, which goes when the session does.
 * @type {WeakMap<object, PromptQueue>}
 */
const queues = new WeakMap();

class PromptQueue {
    /** @type {import('./types').Prompt[]} */
    #contacts = [];
    /** @type {import('./types').Prompt[]} */
    #strangers = [];
    #is_asking = false;

    /** @param {object} session */
    constructor(session) {
        this.session = session;
    }

    /**
     * @param {import('./types').Prompt} prompt
     * @returns {Promise<void>} Resolves once it has been dealt with, or dropped
     */
    async add(prompt) {
        const is_stranger = !_converse.state.roster?.isKnown(prompt.from);
        if (is_stranger) {
            const num_from_sender = this.#strangers.filter(({ from }) => from === prompt.from).length;
            if (this.#strangers.length >= MAX_WAITING_STRANGERS || num_from_sender >= MAX_WAITING_PER_STRANGER) {
                log.warn(`Not asking about what ${prompt.from} sent, as too much from strangers is waiting`);
                return;
            }
        }
        await new Promise((/** @type {(value?: unknown) => void} */ resolve) => {
            (is_stranger ? this.#strangers : this.#contacts).push({ ...prompt, onDone: () => resolve() });
            if (!this.#is_asking) this.#askAll();
        });
    }

    async #askAll() {
        this.#is_asking = true;
        while (this.session === _converse.session) {
            const prompt = this.#contacts.shift() ?? this.#strangers.shift();
            if (!prompt) break;

            try {
                await this.#ask(prompt);
            } catch (e) {
                log.error(e);
            }
            prompt.onDone();
        }
        this.#is_asking = false;
    }

    /** @param {import('./types').Prompt} prompt */
    async #ask({ ask, onAccepted }) {
        const answer = await ask();
        // Another account may have logged in before the user answered.
        if (!answer || this.session !== _converse.session) return;

        const done = onAccepted(answer).catch((e) => log.error(e));
        await waitAtMost(done, ACCEPTED_TIMEOUT);
    }
}

/**
 * Asks the user about something that someone else sent, such as an
 * invitation. Anyone can send these, so the user is asked one thing at a
 * time, those on the roster go first, and only so much from strangers may wait.
 * @param {import('./types').Prompt} prompt
 * @returns {Promise<void>} Resolves once it has been dealt with, or dropped
 */
export async function askUser(prompt) {
    const session = _converse.session;
    await api.waitUntil('rosterContactsFetched');
    if (session !== _converse.session) return;

    if (!queues.has(session)) queues.set(session, new PromptQueue(session));
    await queues.get(session).add(prompt);
}
