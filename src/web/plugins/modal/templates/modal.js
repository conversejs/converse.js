import { html } from 'lit';
import { __ } from 'i18n';
import { modal_header_close_button } from './buttons.js';

/**
 * @param {string} type
 * @param {'danger'|'warning'|'info'} message
 */
function tplAlert(type, message) {
    return html`<div class="alert alert-${type}" role="alert">${message}</div>`;
}

/**
 * @param {import ('../modal').default} el
 * @param {{ onCancel: (ev: Event) => void, onClose: () => void }} handlers
 */
export default (el, { onCancel, onClose }) => {
    const alert = el.state?.get('alert');
    const level = el.state?.get('level') ?? '';
    const title_id = `${el.nodeName.toLowerCase()}-title`;
    const i18n_offline = __(
        'You are offline. This needs a connection, so it has to wait until you are connected again.',
    );
    return html`
        <dialog class="modal" aria-labelledby="${title_id}" @cancel=${onCancel} @close=${onClose}>
            <div class="modal-dialog">
                <div class="modal-content">
                    <div class="modal-header ${level}">
                        <h5 class="modal-title" id="${title_id}">${el.getModalTitle()}</h5>
                        ${modal_header_close_button}
                    </div>
                    <div class="modal-body">
                        ${el.needsConnection() ? tplAlert('warning', i18n_offline) : ''}
                        ${alert ? tplAlert(alert.type, alert.message) : ''} ${el.renderModal()}
                    </div>
                    ${el.renderModalFooter()}
                </div>
            </div>
        </dialog>
    `;
};
