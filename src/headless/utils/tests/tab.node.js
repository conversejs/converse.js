import { describe, expect, it } from 'vitest';
import '../../shims/node-dom.js';
import { getTabStorageOrigin } from '../tab.js';

describe('The session store under Node', () => {
    it("is the process's own, so that its stream is resumed after a crash", async () => {
        expect(await getTabStorageOrigin()).toBe('own');
    });
});
