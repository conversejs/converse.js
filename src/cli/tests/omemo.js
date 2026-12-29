/**
 * OMEMO from the command line: how devices and their trust are shown, and that
 * changing trust is refused at restricted access. What the daemon answers is
 * covered at the protocol seam, in daemon/tests/omemo.js.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startDaemon } from '../../daemon/tests/harness.js';
import { EXIT } from '../exit-codes.js';
import { formatDevice, formatDeviceList, formatMessage } from '../format.js';
import { run } from './run.js';

const JULIET = 'juliet@capulet.lit';

describe('converse omemo output', () => {
    const legacy = { version: 'legacy', active: true, trust: 'undecided', fingerprint: 'ab12' };
    const omemo2 = { version: 'omemo2', active: true, trust: 'undecided', fingerprint: 'cd34' };
    const device = { id: '555', this_device: false, active: true, trust: 'undecided', versions: [legacy, omemo2] };

    it('shows a device on one line: its id, its trust, then its fingerprint for each OMEMO version', () => {
        expect(formatDevice(device)).toBe('555  undecided  legacy ab12  omemo2 cd34\n');
    });

    it('brackets what is notable about a device', () => {
        const versions = [legacy, { ...omemo2, fingerprint: null }];
        expect(formatDevice({ ...device, this_device: true, active: false, versions })).toBe(
            '555  undecided  legacy ab12  (this daemon, inactive, no omemo2 fingerprint yet)\n',
        );
    });

    it('brackets in what the OMEMO versions of a device differ', () => {
        const versions = [
            { ...legacy, trust: 'untrusted' },
            { ...omemo2, active: false },
        ];
        expect(formatDevice({ ...device, versions })).toBe(
            '555  undecided  legacy ab12  omemo2 cd34  (legacy untrusted, omemo2 undecided, omemo2 inactive)\n',
        );
    });

    it('does not let a device id pass as another device', () => {
        const line = formatDevice({ ...device, id: '555\n  666  trusted' });
        expect(line).toBe('"555\\n  666  trusted"  undecided  legacy ab12  omemo2 cd34\n');
    });

    it('says whether encryption is on for the conversation, above its devices', () => {
        expect(formatDeviceList({ conversation: JULIET, encrypted: true, devices: [] })).toBe(
            `${JULIET}  encryption on\n  no OMEMO devices\n`,
        );
    });

    it('says why a message could not be decrypted, rather than showing it as a gap', () => {
        const message = {
            id: 'm1',
            conversation: JULIET,
            from: JULIET,
            time: '2026-10-20T10:00:00.000Z',
            body: null,
            encryption: { scheme: 'omemo', status: 'undecryptable', error: 'not encrypted for this device' },
            reply_to: null,
            edited: null,
            retracted: null,
            reactions: {},
        };
        const line = formatMessage(message, { now: new Date('2026-10-20T10:01:00.000Z') });
        expect(line).toContain('[could not be decrypted: not encrypted for this device]');
    });
});

describe('converse omemo commands', () => {
    let daemon;

    beforeAll(async () => {
        daemon = await startDaemon({ roster: [{ jid: JULIET, name: 'Juliet Capulet' }] });
    });

    afterAll(() => daemon?.stop());

    it('refuses to change trust at restricted access, which is what the CLI uses by default', async () => {
        const { code, stdout, stderr } = await run(daemon.env, 'omemo', 'trust', JULIET, '555', 'trusted');
        expect(code).toBe(EXIT.ERROR);
        expect(stdout).toBe('');
        expect(stderr).toContain('only available at full access');
    });

    it('expects a contact, a device and a trust state', async () => {
        const { code, stderr } = await run(daemon.env, 'omemo', 'trust', JULIET, '555');
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toContain('Expected a contact, a device id and a trust state.');
    });
});
