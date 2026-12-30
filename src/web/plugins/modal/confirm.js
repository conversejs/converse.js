import { api, constants, u } from '@converse/headless';
import BaseModal from 'plugins/modal/modal.js';
import { isComposing } from 'utils/keyboard.js';
import tplPrompt from './templates/prompt.js';

export default class Confirm extends BaseModal {
    constructor(options) {
        super(options);
        this.confirmation = u.getOpenPromise();
        /** @type {import('./types').Field[]} */
        this.fields = [];

        this.onEnterKey = /** @param {KeyboardEvent} ev */ (ev) => {
            if (ev.key === constants.KEYCODES.ENTER && !isComposing(ev)) {
                ev.preventDefault();
                ev.stopPropagation();
                const button = /** @type {HTMLFormElement} */ (this.querySelector('form.confirm button[type=submit]'));
                button.click();
            }
        };
    }

    initialize() {
        super.initialize();
        this.listenTo(this.state, 'change', () => this.requestUpdate());
    }

    /**
     * @param {string} return_value
     */
    onClosed(return_value) {
        if (return_value === 'confirm') {
            this.confirmation.resolve(this.fields);
        } else {
            this.confirmation.reject();
        }
    }

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener('keydown', this.onEnterKey);
    }

    disconnectedCallback() {
        this.removeEventListener('keydown', this.onEnterKey);
        super.disconnectedCallback();
        // Without effect if it was closed. Otherwise it was taken off the page, so nobody can answer.
        this.confirmation.reject();
    }

    insertIntoDOM() {
        super.insertIntoDOM();
        if (!this.isConnected) this.confirmation.reject();
    }

    renderModal() {
        return tplPrompt(this);
    }

    getModalTitle() {
        return this.state.get('title');
    }

    renderModalFooter() {
        return '';
    }

    /**
     * @param {SubmitEvent} ev
     */
    onConfirmation(ev) {
        ev.preventDefault();
        const form = /** @type {HTMLFormElement} */ (ev.target);
        const form_data = new FormData(form);
        const fields = (this.state.get('fields') || []).map(
            /** @param {import('./types.js').Field} field */ (field) => {
                const value = form_data.get(field.name);
                field.value = /** @type {string} */ (value);
                if (field.challenge) {
                    field.challenge_failed = value !== field.challenge;
                }
                return field;
            },
        );

        if (fields.filter((c) => c.challenge_failed).length) {
            this.state.set('fields', fields);
            // Setting an array doesn't trigger a change event
            this.state.trigger('change');
            return;
        }
        this.fields = fields;
        this.close('confirm');
    }
}

api.elements.define('converse-confirm-modal', Confirm);
