/**
 * Runs under Node, pinning the escaping that `MUC#getAllKnownNicknamesRegex`
 * relies on: nicknames are interpolated into a `u`-flag RegExp, where every
 * regex metacharacter must be escaped.
 */
import { describe, expect, it } from 'vitest';
import p from '../parse-helpers.js';

/**
 * Builds the mention regex exactly as `MUC#getAllKnownNicknamesRegex` does.
 * @param {string} nick
 */
const mentionRegexFor = (nick) => RegExp(`(?:\\p{P}|\\p{Z}|^)@(${p.escapeRegexString(nick)})(?![\\w@-])`, 'uig');

describe('escapeRegexString, under Node', () => {
    it('escapes "]" so a bracketed nick does not break the u-flag mention regex', () => {
        expect(p.escapeRegexString(']')).toBe('\\]');
    });

    it('still matches a mention of a bracketed nick', () => {
        // Biboumi-style IRC bridge nicks arrive wrapped in square brackets.
        // With the "u" flag an unescaped "]" is a raw bracket SyntaxError.
        const match = mentionRegexFor('[irc-user]').exec('hey @[irc-user]!');
        expect(match?.[1]).toBe('[irc-user]');
    });
});
