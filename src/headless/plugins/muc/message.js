import { Strophe } from 'strophe.js';
import api from '../../shared/api/index.js';
import { safeSave } from '../../utils/init.js';
import BaseMessage from '../../shared/message.js';

class MUCMessage extends BaseMessage {
    /**
     * @typedef {import('./occupant').default} MUCOccupant
     */
    initialize() {
        super.initialize();

        // If `type` changes from `error` to `groupchat`, we want to set the occupant. See #2733
        this.on('change:type', () => this.setOccupant());
        this.setOccupant();

        /**
         * Triggered once a { @link MUCMessage} has been created and initialized.
         * @event _converse#chatRoomMessageInitialized
         * @type {MUCMessage}
         * @example _converse.api.listen.on('chatRoomMessageInitialized', model => { ... });
         */
        api.trigger('chatRoomMessageInitialized', this);
    }

    get occupants() {
        return this.get('type') === 'chat' ? this.chatbox.collection : this.chatbox.occupants;
    }

    getDisplayName() {
        return this.occupant?.getDisplayName() || this.get('nick');
    }

    /**
     * Determines whether this message may be moderated,
     * based on configuration settings and server support.
     * @method _converse.ChatRoomMessages#mayBeModerated
     * @returns {Promise<boolean>}
     */
    async mayBeModerated() {
        if (typeof this.get('from_muc') === 'undefined') {
            // If from_muc is not defined, then this message hasn't been
            // reflected yet, which means we won't have a XEP-0359 stanza id.
            return;
        }
        return (
            ['all', 'moderator'].includes(api.settings.get('allow_message_retraction')) &&
            this.get(`stanza_id ${this.get('from_muc')}`) &&
            (await this.chatbox.canModerateMessages())
        );
    }

    checkValidity() {
        const result = super.checkValidity();
        !result && this.chatbox.debouncedRejoin();
        return result;
    }

    onOccupantRemoved() {
        this.stopListening(this.occupant);
        delete this.occupant;
        this.listenTo(this.occupants, 'add', this.onOccupantAdded);
    }

    /**
     * @param {MUCOccupant} [occupant]
     */
    onOccupantAdded(occupant) {
        if (this.get('occupant_id')) {
            if (occupant.get('occupant_id') !== this.get('occupant_id')) {
                return;
            }
        } else if (occupant.get('nick') !== Strophe.getResourceFromJid(this.get('from'))) {
            return;
        }
        this.setOccupant(occupant);
    }

    getOccupant() {
        return this.occupant || this.setOccupant();
    }

    /**
     * Whether this message was sent before the MUC was created anew.
     * @returns {boolean}
     */
    isFromEarlierRoom() {
        const recreated_at = this.chatbox.get('recreated_at');
        return !!recreated_at && new Date(this.get('time')) < new Date(recreated_at);
    }

    /**
     * @param {MUCOccupant} [occupant]
     * @return {MUCOccupant}
     */
    setOccupant(occupant) {
        if (!['groupchat', 'chat'].includes(this.get('type')) || this.isEphemeral()) {
            return;
        }

        if (occupant) {
            this.occupant = occupant;
        } else if (this.get('type') === 'chat' && this.get('sender') === 'them') {
            this.occupant = this.chatbox;
        } else {
            if (this.occupant) return;

            const nick = Strophe.getResourceFromJid(this.get('from'));
            const occupant_id = this.get('occupant_id');
            if (this.isFromEarlierRoom()) {
                // Only an occupant-id or real JID can tie the sender to
                // someone in the room as it is now. A nick could be someone else.
                const jid = this.get('from_real_jid');
                this.occupant =
                    (occupant_id && this.occupants.get(occupant_id)) ||
                    (jid && this.occupants.findWhere({ jid: Strophe.getBareJidFromJid(jid) })) ||
                    undefined;
                if (!this.occupant) return;
            } else if (nick || occupant_id) {
                const data = { nick, occupant_id, jid: this.get('from_real_jid') };
                this.occupant = this.occupants.findOccupant(data);
                if (!this.occupant) {
                    this.occupant = this.occupants.findOccupantWithoutId(data);
                    // Take the occupant to be this sender, so that messages with
                    // other occupant ids don't match it too. Not for a member
                    // though, whose nick match can't be verified by a message.
                    if (this.occupant && occupant_id && !this.occupant.isMember()) {
                        this.occupant.save({ occupant_id });
                    }
                }
            }

            if (!this.occupant) {
                const jid = this.get('from_real_jid');
                if (!nick && !occupant_id && !jid) {
                    // Tombstones of retracted messages might have no occupant info
                    return;
                }

                this.occupant = this.occupants.create({ nick, occupant_id, jid });

                if (api.settings.get('muc_send_probes')) {
                    const jid = `${this.chatbox.get('jid')}/${nick}`;
                    api.user.presence.send({ to: jid, type: 'probe' });
                }
            }
        }

        // Only a match by occupant-id reliably identifies the sender. A nick
        // might since have been taken by someone else.
        const occupant_id = this.get('occupant_id');
        const occupant_jid = this.occupant.get('jid');
        if (
            occupant_id &&
            occupant_jid &&
            this.occupant.get('occupant_id') === occupant_id &&
            this.get('from_real_jid') !== occupant_jid
        ) {
            this.save('from_real_jid', occupant_jid);
        }

        // Kept on the message, so that the badge stays after the occupant leaves.
        const markBot = () => this.occupant?.get('is_bot') && !this.get('is_bot') && safeSave(this, { is_bot: true });
        markBot();
        this.listenTo(this.occupant, 'change:is_bot', markBot);

        this.trigger('occupant:add');
        this.listenTo(this.occupant, 'change', (changed) => this.trigger('occupant:change', changed));
        this.listenTo(this.occupant, 'vcard:add', (changed) => this.trigger('occupant:change', changed));
        this.listenTo(this.occupant, 'vcard:change', (changed) => this.trigger('occupant:change', changed));
        this.listenTo(this.occupant, 'destroy', this.onOccupantRemoved);
        this.stopListening(this.occupants, 'add', this.onOccupantAdded);

        return this.occupant;
    }
}

export default MUCMessage;
