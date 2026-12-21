/**
 * Contacts on the roster, and who they are.
 * @module @converse/cli/commands/contacts
 */
import { request, takeOne } from '../context.js';
import { EXIT } from '../exit-codes.js';
import { formatContact, formatContactDetails, formatJSON, quote } from '../format.js';
import { flag, option, repeatable } from '../options.js';
import { CONTACT, LOOKUP_EXITS } from './shared.js';

/**
 * Answers a contact's request, or removes them: each takes one contact, and
 * prints what became of them.
 * @param {string} method
 * @param {(jid: string) => string} done - What to print once it's done
 * @returns {import('../types').Command['run']}
 */
const changeContact = (method, done) => async (ctx) => {
    const { options, out } = ctx;
    const jid = takeOne(ctx, 'contact');
    const result = await request(ctx, method, { jid });
    out(options.json ? formatJSON(result) : done(result.jid));
    return EXIT.OK;
};

/** @type {Record<string, import('../types').Command>} */
export const CONTACTS_COMMANDS = {
    contacts: {
        summary: 'List your roster contacts with their presence',
        description:
            "List your roster contacts: JID, presence, and name. A query matches a contact's name or " +
            'JID, ignoring case. Someone who asked to see your presence, and has no answer yet, is ' +
            'listed too, marked [wants to subscribe], with the note they sent quoted at full access: ' +
            'answer them with contacts approve or contacts deny.',
        args: [['[query]', 'Only contacts whose name or JID contains this']],
        examples: ['converse contacts juliet'],
        async run(ctx) {
            const { args, options, out, err } = ctx;
            const query = args.length ? args.join(' ') : undefined;
            /** @type {{ contacts: import('@converse/daemon/types').ContactSummary[] }} */
            const { contacts } = await request(ctx, 'contacts.list', { query });
            if (options.json) {
                contacts.forEach((c) => out(formatJSON(c)));
            } else if (contacts.length) {
                contacts.forEach((c) => out(formatContact(c)));
            } else {
                err(query === undefined ? 'No contacts.\n' : `No contacts match ${quote(query)}.\n`);
            }
            return EXIT.OK;
        },
    },
    'contacts add': {
        summary: 'Add a contact, and ask to see their presence (full access)',
        description:
            'Put a JID on your roster and ask to see their presence. With --approve, also let ' +
            'them see yours before they ask (pre-approval, RFC 6121 3.4), so that their request ' +
            'is accepted with no answer from you. Adding someone who asked first accepts their ' +
            'request. No note is sent with the request. Someone already on your roster gets ' +
            'only what is missing, and the name and groups you give, keeping those you do not, ' +
            'and the exit code is still 0, so a setup script can run it every time. Needs full access: who is on the roster ' +
            'decides who sees your presence and who can message you.',
        args: [['<jid>', 'The JID to add, such as juliet@capulet.lit']],
        options: [
            option('name', '<name>', 'The name to show for them on your roster'),
            repeatable('group', '<group>', 'Put them in this roster group. Give it once for each group'),
            flag('approve', 'Also let them see your presence, before they ask'),
        ],
        examples: [
            'converse contacts add juliet@capulet.lit --name Juliet --group Family',
            'converse contacts add owner@example.org --approve',
        ],
        async run(ctx) {
            const { options, out } = ctx;
            const jid = takeOne(ctx, 'JID');
            const params = { jid, name: options.name, groups: options.group ?? [], approve: !!options.approve };
            /** @type {{ contact: import('@converse/daemon/types').ContactSummary, added: boolean, changed: boolean, asked: boolean }} */
            const result = await request(ctx, 'contacts.add', params);
            if (options.json) {
                out(formatJSON(result));
                return EXIT.OK;
            }
            const { contact, added, changed, asked } = result;
            const said = [];
            if (added) {
                said.push(`Added ${contact.jid}, and asked to see their presence.`);
            } else {
                if (changed) said.push(`Changed the name or groups of ${contact.jid}.`);
                if (asked) said.push(`Asked to see the presence of ${contact.jid}.`);
                if (!said.length) said.push(`${contact.jid} is already a contact.`);
            }
            if (options.approve) said.push('They may see yours.');
            out(`${said.join(' ')}\n`);
            return EXIT.OK;
        },
    },
    'contacts remove': {
        summary: 'Remove a contact (full access)',
        description:
            'Take a contact off your roster. You then stop seeing their presence, and they stop ' +
            'seeing yours. Needs full access.',
        args: [CONTACT],
        exits: LOOKUP_EXITS,
        examples: ['converse contacts remove juliet@capulet.lit'],
        run: changeContact('contacts.remove', (jid) => `Removed ${jid}.\n`),
    },
    'contacts approve': {
        summary: 'Let a contact see your presence (full access)',
        description:
            'Let a contact see your presence: the answer to their request, or, before they ask, ' +
            'pre-approval of it. Needs full access.',
        args: [CONTACT],
        exits: LOOKUP_EXITS,
        examples: ['converse contacts approve juliet@capulet.lit'],
        run: changeContact('contacts.approve', (jid) => `${jid} may see your presence.\n`),
    },
    'contacts deny': {
        summary: "Refuse a contact's request to see your presence (full access)",
        description:
            "Refuse a contact's request to see your presence, or stop them seeing it if they " +
            'already do. Someone who only asked, and is not on your roster, is then forgotten, ' +
            'unless you have a conversation with them: they are then still listed by contacts, ' +
            'as anyone you chatted with is. ' +
            'Needs full access.',
        args: [CONTACT],
        exits: LOOKUP_EXITS,
        examples: ['converse contacts deny stranger@example.org'],
        run: changeContact('contacts.deny', (jid) => `${jid} may not see your presence.\n`),
    },
    whois: {
        summary: "Show a contact's vCard and connected clients",
        description:
            "Show a contact's vCard, and each client they are connected with, with the identities " +
            'each client advertises. A client advertising client/bot says so of itself: it is a ' +
            'label, not a proof.',
        args: [CONTACT],
        exits: LOOKUP_EXITS,
        examples: ['converse whois "Juliet Capulet"'],
        async run(ctx) {
            const { options, out } = ctx;
            const jid = takeOne(ctx, 'contact');
            /** @type {import('@converse/daemon/types').ContactDetails} */
            const details = await request(ctx, 'contacts.whois', { jid });
            out(options.json ? formatJSON(details) : formatContactDetails(details));
            return EXIT.OK;
        },
    },
};
