import { Strophe } from 'strophe.js';
import api from '../../shared/api/index.js';
import { safeSave } from '../../utils/init.js';
import BaseMessage from '../../shared/message.js';

/**
 * Represents a (non-MUC) message.
 * These can be either `chat`, `normal` or `headline` messages.
 * @namespace _converse.Message
 * @memberOf _converse
 * @example const msg = new Message({'message': 'hello world!'});
 */
class Message extends BaseMessage {
    initialize() {
        super.initialize();
        this.initialized = this.setup();
    }

    async setup() {
        // If `type` changes from `error` to `chat`, we want to set the contact. See #2733
        this.on('change:type', () => this.setContact());

        await this.setContact();
        /**
         * Triggered once a {@link Message} has been created and initialized.
         * @event _converse#messageInitialized
         * @type {Message}
         * @example _converse.api.listen.on('messageInitialized', model => { ... });
         */
        await api.trigger('messageInitialized', this, { synchronous: true });
    }

    async setContact() {
        if (['chat', 'normal'].includes(this.get('type'))) {
            await this.setModelContact(Strophe.getBareJidFromJid(this.get('from')));
            this.watchForBot();
        }
    }

    /**
     * Marks this message as coming from a bot once the resource that sent it
     * advertises itself as one. The mark is kept, so the badge stays after
     * that resource goes offline.
     */
    watchForBot() {
        const name = Strophe.getResourceFromJid(this.get('from') ?? '');
        const resources = /** @type {import('../roster/contact').default} */ (this.contact)?.presence?.resources;
        if (!name || !resources || this.get('sender') !== 'them' || this.get('is_bot')) return;

        const mark = () => {
            if (!resources.get(name)?.get('is_bot')) return;
            this.stopListening(resources);
            safeSave(this, { is_bot: true });
        };
        this.stopListening(resources);
        this.listenTo(resources, 'add change:is_bot', mark);
        mark();
    }

    getDisplayName() {
        if (this.contact) {
            return this.contact.getDisplayName();
        } else if (this.vcard) {
            return this.vcard.getDisplayName();
        } else {
            return this.get('from');
        }
    }
}

export default Message;
