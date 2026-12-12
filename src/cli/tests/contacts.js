/**
 * Contacts and presence from the command line: the commands, their output and
 * their exit codes. What the daemon answers is covered at the protocol seam.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { converse } from '@converse/headless';
import { JID, startDaemon } from '../../daemon/tests/harness.js';
import { EXIT } from '../exit-codes.js';
import { run } from './run.js';

const { stx } = converse.env;

const JULIET = 'juliet@capulet.lit';
const MERCUTIO = 'mercutio@montague.lit';

describe('converse contacts', () => {
    let daemon;

    beforeAll(async () => {
        daemon = await startDaemon({
            roster: [
                { jid: JULIET, name: 'Juliet Capulet' },
                { jid: MERCUTIO, name: 'Mercutio' },
            ],
        });
    });

    afterAll(() => daemon?.stop());

    it('lists each contact on one line: JID, presence, then the name, quoted', async () => {
        const { code, stdout, stderr } = await run(daemon.env, 'contacts');
        expect({ code, stderr }).toEqual({ code: EXIT.OK, stderr: '' });
        expect(stdout).toBe(`${JULIET}  offline  "Juliet Capulet"\n${MERCUTIO}  offline  "Mercutio"\n`);
    });

    it('filters by the words after the command', async () => {
        const { stdout } = await run(daemon.env, 'contacts', 'mercutio');
        expect(stdout).toBe(`${MERCUTIO}  offline  "Mercutio"\n`);
    });

    it('says so, on stderr, when nothing matches', async () => {
        const { code, stdout, stderr } = await run(daemon.env, 'contacts', 'Paris');
        expect({ code, stdout, stderr }).toEqual({ code: EXIT.OK, stdout: '', stderr: 'No contacts match "Paris".\n' });
    });

    it('exits not found from whois for a name nobody has', async () => {
        const { code, stderr } = await run(daemon.env, 'whois', 'Paris');
        expect(code).toBe(EXIT.NOT_FOUND);
        expect(stderr).toContain('converse contacts');
    });

    it("shows the commands an error points at, but not a value of the user's that looks like one", async () => {
        const { code, stderr } = await run(daemon.env, 'whois', 'drafts.list');
        expect(code).toBe(EXIT.NOT_FOUND);
        expect(stderr).toBe(
            'converse: No contact or room is called "drafts.list". Check the spelling, or list your ' +
                'contacts with "converse contacts".\n',
        );
    });

    it('refuses to add a contact from restricted access', async () => {
        const { code, stderr } = await run(daemon.env, 'contacts', 'add', 'romeo@montague.lit');
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toBe(
            'converse: "contacts.add" is only available at full access, and this connection is restricted.\n',
        );
    });

    it('refuses presence from restricted access, which is what the CLI uses, and says how to allow it', async () => {
        const { code, stderr } = await run(daemon.env, 'presence', 'set', 'dnd', 'In a meeting');
        expect(code).toBe(EXIT.ERROR);
        expect(stderr).toContain("Restricted access can't change your presence");
        expect(stderr).toContain('"policy.presence"');
    });
});

describe('converse contacts add, remove, approve and deny', () => {
    const ROMEO = 'romeo@montague.lit';
    const STRANGER = 'stranger@example.org';
    let daemon;

    beforeAll(async () => {
        daemon = await startDaemon({ roster: [{ jid: JULIET, name: 'Juliet Capulet' }], access: 'full' });
    });

    afterAll(() => daemon?.stop());

    it('adds a contact with a name and groups, and says what it asked for', async () => {
        const { code, stdout, stderr } = await run(
            daemon.env,
            ...['contacts', 'add', ROMEO, '--name', 'Romeo', '--group', 'Montagues', '--group', 'Verona'],
            '--approve',
        );
        expect({ code, stderr }).toEqual({ code: EXIT.OK, stderr: '' });
        expect(stdout).toBe(`Added ${ROMEO}, and asked to see their presence. They may see yours.\n`);
    });

    it('adds a contact already there again with exit code 0, saying so', async () => {
        const { code, stdout } = await run(daemon.env, 'contacts', 'add', ROMEO);
        expect({ code, stdout }).toEqual({ code: EXIT.OK, stdout: `${ROMEO} is already a contact.\n` });
    });

    it('says so when adding a contact already there changes their groups', async () => {
        const { code, stdout } = await run(daemon.env, 'contacts', 'add', ROMEO, '--group', 'Mantua');
        expect({ code, stdout }).toEqual({ code: EXIT.OK, stdout: `Changed the name or groups of ${ROMEO}.\n` });
    });

    it('lists a pending request with its note quoted, and approves it', async () => {
        daemon.receive(stx`
            <presence xmlns="jabber:client" from="${STRANGER}" to="${JID}" type="subscribe">
                <status>Let me in</status>
            </presence>`);
        const list = async () => (await run(daemon.env, 'contacts', 'stranger')).stdout;
        let listing = await list();
        for (let i = 0; i < 50 && !listing; i++) listing = await list();
        expect(listing).toBe(`${STRANGER}  offline  -  [wants to subscribe: "Let me in"]\n`);
        const { code, stdout } = await run(daemon.env, 'contacts', 'approve', STRANGER);
        expect({ code, stdout }).toEqual({ code: EXIT.OK, stdout: `${STRANGER} may see your presence.\n` });
    });

    it('denies and removes, by name or JID, and exits not found for someone who is not a contact', async () => {
        expect((await run(daemon.env, 'contacts', 'deny', 'Juliet Capulet')).stdout).toBe(
            `${JULIET} may not see your presence.\n`,
        );
        expect((await run(daemon.env, 'contacts', 'remove', ROMEO)).stdout).toBe(`Removed ${ROMEO}.\n`);
        expect((await run(daemon.env, 'contacts', 'remove', ROMEO)).code).toBe(EXIT.NOT_FOUND);
    });
});
