import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStreamStore } from '../stream-store.js';

const KEY = 'strophe-sm:romeo@montague.lit';
const STATE = { id: 'some-long-sm-id', hIn: 36, hOut: 29, resumeSupported: true, unacked: [] };

describe('The stream management store', () => {
    let dir;
    let file;

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'converse-stream-'));
        file = path.join(dir, 'stream.json');
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('gives a store made after a restart the state saved before it, owner-only', () => {
        const store = createStreamStore(file);
        store.save(KEY, STATE);
        expect(fs.existsSync(file)).toBe(false);
        vi.runAllTimers();

        expect(createStreamStore(file).load(KEY)).toEqual(STATE);
        expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    });

    it('keeps the state it has through a stop over a dead connection, for the next start to resume', () => {
        const store = createStreamStore(file);
        store.save(KEY, STATE);
        store.keep();
        // As the logout that follows sends its stanzas into the dead connection, and closes the stream.
        store.save(KEY, { ...STATE, hOut: 31 });
        store.clear(KEY);
        store.flush();

        expect(createStreamStore(file).load(KEY)).toEqual(STATE);
    });

    it('forgets a stream at once when it is cleared, as a closed one is', () => {
        const store = createStreamStore(file);
        store.save(KEY, STATE);
        store.flush();
        store.clear(KEY);

        expect(fs.existsSync(file)).toBe(false);
        expect(createStreamStore(file).load(KEY)).toBeNull();
    });
});
