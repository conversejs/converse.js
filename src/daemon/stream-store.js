/**
 * Keeps what XEP-0198 Stream Management needs to resume the stream in a file,
 * so that a daemon started again, after a crash or after a stop while the
 * connection was dead, resumes the stream it had: it stays in its rooms, and
 * the server sends it what arrived in between. Strophe otherwise keeps it in
 * memory, which the process takes with it.
 * @module @converse/daemon/stream-store
 */
import fs from 'node:fs';
import { log } from '@converse/headless';
import { readStateFile, writeStateFile } from './state-file.js';

/**
 * How long a change waits to be saved. The counter of stanzas received
 * changes with each one, so a burst of them is one write. A crash loses at
 * most this much: a counter behind has the server send those stanzas again,
 * which headless recognises as ones it has.
 */
const SAVE_DELAY = 1000;

/**
 * @param {string} file - Where the state is kept, in the account's state directory
 * @returns {import('strophe.js').SMStorageBackend & { flush: () => void, keep: () => void }}
 */
export function createStreamStore(file) {
    /** @type {Record<string, import('strophe.js').SMState>} */
    const states = readStateFile(file, {}, 'the stream management state');
    /** @type {ReturnType<typeof setTimeout>|null} */
    let pending = null;
    let kept = false;

    const flush = () => {
        clearTimeout(pending ?? undefined);
        pending = null;
        // Saved from a timer, or as the daemon stops, so there's no caller to tell.
        try {
            if (Object.keys(states).length) writeStateFile(file, states);
            else fs.rmSync(file, { force: true });
        } catch (e) {
            log.error(`Couldn't save the stream management state to ${file}: ${/** @type {Error} */ (e).message}`);
        }
    };

    return {
        load: (key) => states[key] ?? null,
        save(key, state) {
            if (kept) return;

            // A copy, since Strophe goes on changing the one it passes.
            states[key] = JSON.parse(JSON.stringify(state));
            pending ??= setTimeout(flush, SAVE_DELAY);
        },
        clear(key) {
            if (kept) return;

            delete states[key];
            // At once: a stream that was closed mustn't be resumed after a crash.
            flush();
        },
        flush,
        /**
         * Saves the state now, and keeps it as it is from then on, through
         * whatever is sent into a dead connection and its closing, which
         * would forget it.
         */
        keep() {
            flush();
            kept = true;
        },
    };
}
