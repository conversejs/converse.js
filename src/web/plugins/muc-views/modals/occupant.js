import { html } from 'lit';
import { until } from 'lit/directives/until.js';
import { _converse, api, converse, Model } from '@converse/headless';
import { __ } from 'i18n';
import BaseModal from 'plugins/modal/modal.js';
import tplOccupantModal from './templates/occupant.js';

const { u } = converse.env;

export default class OccupantModal extends BaseModal {
    constructor(options) {
        super();
        this.message = options.message;
        this.addEventListener('affiliationChanged', () => this.alert(__('Affiliation changed')));
        this.addEventListener('roleChanged', () => this.alert(__('role changed')));
    }

    initialize() {
        super.initialize();
        const model = this.model ?? this.message;
        this.listenTo(model, 'change', () => this.requestUpdate());
        /**
         * Triggered once the OccupantModal has been initialized
         * @event _converse#occupantModalInitialized
         * @type {Record<string, any>}
         * @example _converse.api.listen.on('occupantModalInitialized', data);
         */
        api.trigger('occupantModalInitialized', { 'model': this.model, 'message': this.message });
    }

    renderModal() {
        return tplOccupantModal(this);
    }

    renderModalFooter() {
        return html`${until(this.#renderAddToContacts(), '')}`;
    }

    /**
     * A footer with a button to add the occupant to the contacts, if they
     * can be added: their address is known, and they aren't a contact yet.
     * @returns {Promise<import('lit').TemplateResult|''>}
     */
    async #renderAddToContacts() {
        // In singleton mode there's no roster to add them to.
        if (api.settings.get('singleton')) return '';

        const model = this.model ?? this.message;
        const jid = model?.get('jid');
        const muc = this.model?.collection?.chatroom;
        const can_see_real_jids = muc?.features.get('nonanonymous') || muc?.getOwnRole() === 'moderator';
        if (!jid || !can_see_real_jids || jid === _converse.session.get('bare_jid')) return '';
        if (await api.contacts.get(jid)) return '';

        return html`<div class="modal-footer justify-content-end">
            <button class="btn btn-primary" type="button" @click=${() => this.addToContacts()}>
                ${__('Add to Contacts')}
            </button>
        </div>`;
    }

    /**
     * @param {MouseEvent} ev
     */
    openChat(ev) {
        ev.preventDefault();
        api.trigger('openConversation', { view: 'chat', jid: this.model.get('jid') });
        this.close();
    }

    getVcard() {
        const model = this.model ?? this.message;
        if (model.vcard) {
            return model.vcard;
        }
        const jid = model?.get('jid') || model?.get('from');
        return jid ? _converse.state.vcards.get(jid) : null;
    }

    getModalTitle() {
        const model = this.model ?? this.message;
        return model?.getDisplayName();
    }

    addToContacts() {
        const model = this.model ?? this.message;
        const jid = model.get('jid');
        if (jid) api.modal.show('converse-add-contact-modal', { state: new Model({ jid }) });
    }

    toggleForm(ev) {
        const toggle = u.ancestor(ev.target, '.toggle-form');
        const form = toggle.getAttribute('data-form');
        if (form === 'row-form') {
            this.show_role_form = !this.show_role_form;
        } else {
            this.show_affiliation_form = !this.show_affiliation_form;
        }
        this.requestUpdate();
    }
}

api.elements.define('converse-muc-occupant-modal', OccupantModal);
