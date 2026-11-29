/**
 * @module converse-reaction-picker
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */

/**
 * @typedef {import('@converse/headless').BaseMessage} BaseMessage
 * @typedef {import('@converse/headless').ChatBoxOrMUC} ChatBoxOrMUC
 * @typedef {import('lit').TemplateResult} TemplateResult
 */
import { CustomElement } from 'shared/components/element.js';
import { api } from '@converse/headless';
import AnchoredPopover from 'utils/anchored-popover.js';
import tplReactionPicker from './templates/reaction-picker.js';
import { sendReaction, getPopularReactions } from './utils.js';
import './emoji-picker-dropdown.js';
import 'shared/chat/styles/emoji.scss';
import './reaction-picker.scss';

/**
 * The popular reactions, and a button for the full emoji picker, shown as a
 * popover under the message's actions button.
 */
export default class ReactionPicker extends CustomElement {
    static get properties() {
        return {
            'model': { type: Object },
            'opened': { type: Boolean },
            'popular_reactions_promise': { state: true },
        };
    }

    /** @type {HTMLElement|null} */
    #anchor = null;

    /** @type {AnchoredPopover|null} */
    #popover = null;

    constructor() {
        super();
        /** @type {BaseMessage|null} */
        this.model = null;
        this.opened = false;
        this.popular_reactions_promise = null;
    }

    /**
     * Render the reaction picker UI
     * @returns {TemplateResult|''}
     */
    render() {
        return this.opened ? tplReactionPicker(this) : '';
    }

    /**
     * @param {import('lit').PropertyValues} changed
     */
    updated(changed) {
        super.updated(changed);
        if (changed.has('opened') && this.opened) {
            const picker = /** @type {HTMLElement} */ (this.querySelector('.reaction-picker'));
            this.#popover = new AnchoredPopover(picker, this.#anchor ?? this, {
                placement: 'bottom-end',
                // The browser closed it: Escape, a click outside or another menu opening.
                onClose: () => this.close(),
            });
            this.#popover.show();
        }
    }

    disconnectedCallback() {
        this.close();
        super.disconnectedCallback();
    }

    /**
     * @param {MouseEvent} ev - The click on the "Add Reaction" action
     */
    async open(ev) {
        // The action is an item in the actions menu, which closes, so the
        // picker goes under the button that opens that menu.
        const actions = this.closest('converse-message-actions');
        const btn = /** @type {HTMLElement} */ (ev.currentTarget ?? ev.target);
        this.#anchor = actions?.querySelector('converse-dropdown .dropdown-toggle') ?? btn ?? null;

        await api.emojis.initialize();
        /** @type {ChatBoxOrMUC|undefined} */
        const chatbox = this.model?.collection?.chatbox;
        this.popular_reactions_promise = getPopularReactions(chatbox?.get('allowed_reactions'));
        this.opened = true;
    }

    close() {
        if (!this.opened) return;

        this.opened = false;
        this.#popover?.hide();
        this.#popover = null;
        this.#anchor = null;
        this.popular_reactions_promise = null;
    }

    /**
     * @param {string} emoji - The selected emoji
     */
    onEmojiSelected(emoji) {
        if (!this.model) return;
        sendReaction(this.model, emoji);
        this.close();
    }
}

api.elements.define('converse-reaction-picker', ReactionPicker);
