import BaseModal from 'plugins/modal/modal.js';
import tplAlertModal from './templates/alert.js';
import { api } from '@converse/headless';

class Alert extends BaseModal {
    renderModal() {
        return tplAlertModal(this.state.toJSON());
    }

    getModalTitle() {
        return this.state.get('title');
    }
}

api.elements.define('converse-alert-modal', Alert);
