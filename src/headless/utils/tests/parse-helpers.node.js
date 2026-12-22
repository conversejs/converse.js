/**
 * Runs under Node, pinning the escaping that `MUC#getAllKnownNicknamesRegex`
 * relies on. Mentions themselves are tested in `muc-views/tests/mentions.js`.
 */
import { describe, expect, it } from 'vitest';
import p from '../parse-helpers.js';

describe('escapeRegexString, under Node', () => {
    it('escapes brackets and backslashes exactly once', () => {
        expect(p.escapeRegexString('[irc-user]')).toBe('\\[irc-user\\]');
        expect(p.escapeRegexString('a\\b')).toBe('a\\\\b');
    });

    it('escapes a lone "]", which is a SyntaxError in a regex with the "u" flag', () => {
        expect(RegExp(p.escapeRegexString('foo]'), 'u').test('foo]')).toBe(true);
    });
});
