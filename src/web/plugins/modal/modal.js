import { CustomElement } from 'shared/components/element.js';
import { ConnectionStateController } from 'shared/connection-state.js';
import { api, u, Model, log } from '@converse/headless';
import { isComposing } from 'utils/keyboard.js';
import tplModal from './templates/modal.js';

import './styles/_modal.scss';

/**
 * A modal dialog. It renders a native `<dialog>`, opened with `showModal()`,
 * so that the browser makes the page inert, keeps focus inside, closes it on
 * Escape or the back gesture and returns focus to the opener.
 *
 * It dispatches `converse:modal:show`, `converse:modal:shown`,
 * `converse:modal:hide` and `converse:modal:hidden` on itself. `show` and
 * `hide` can be cancelled with `preventDefault()`.
 *
 * A click on an element with the `data-converse-dismiss` attribute closes it.
 * Bootstrap's `data-bs-dismiss` isn't used, since a page that runs Bootstrap
 * would then close the dialog itself.
 *
 * The same events are also dispatched under Bootstrap's names
 * (`show.bs.modal` etc.). Those are deprecated and will be removed.
 */
class BaseModal extends CustomElement {
    /**
     * @typedef {import('lit').TemplateResult} TemplateResult
     */

    static get properties() {
        return {
            model: { type: Model },
        };
    }

    /** @type {ConnectionStateController|null} */
    #connection_state = null;

    /** Whether `close()` closed the dialog and its `close` event is due. */
    #closing = false;

    /**
     * @param {Record<string, any>} [options]
     */
    constructor(options) {
        super();
        this.model = null;
        this.state = new Model();
        this.listenTo(this.state, 'change', () => this.requestUpdate());

        // The Escape which cancels an IME conversion mustn't close the modal.
        this.addEventListener('keydown', (ev) => {
            if (ev.key === 'Escape' && isComposing(ev)) ev.preventDefault();
        });

        // The dialog itself is only hit around the box, on the backdrop. A
        // press that starts in the box, such as a text selection dragged
        // out of it, doesn't count.
        let pressed_on_backdrop = false;
        this.addEventListener('mousedown', (ev) => {
            pressed_on_backdrop = ev.target === this.dialog;
        });

        // Buttons marked up to dismiss the modal, and a click on the
        // backdrop, close it.
        this.addEventListener('click', (ev) => {
            const target = /** @type {Element} */ (ev.target);
            if (target.closest?.('[data-converse-dismiss]')) {
                this.close();
            } else if (target === this.dialog && pressed_on_backdrop) {
                this.close();
            }
        });

        /** @type {import('@converse/headless').OpenPromise} */
        this.initialized = u.getOpenPromise();

        // Allow properties to be set via passed in options
        Object.assign(this, options);
        setTimeout(() => this.insertIntoDOM());
    }

    /**
     * @returns {HTMLDialogElement|null}
     */
    get dialog() {
        return this.querySelector(':scope > dialog');
    }

    /**
     * @deprecated Call `show()` and `close()` on the modal itself.
     */
    get modal() {
        return { show: () => this.show(), hide: () => this.close() };
    }

    initialize() {
        this.requestUpdate();
        this.initialized.resolve();
    }

    /**
     * Whether what the modal does, in its current state, needs a connection
     * to the server. A modal that says so shows that it's waiting for one
     * while there's none, and its forms can't be submitted until then.
     * @returns {boolean}
     */
    get requires_connection() {
        return false;
    }

    /**
     * @returns {boolean} Whether the modal is waiting for a connection.
     */
    needsConnection() {
        if (!this.requires_connection) return false;

        this.#followConnection();
        return !this.#connection_state.is_online;
    }

    /**
     * Only a modal that has needed a connection follows it.
     */
    #followConnection() {
        if (this.#connection_state) return;

        this.#connection_state = new ConnectionStateController(this);
        // Before a form's own handler gets it, so that nothing is sent into the void.
        this.addEventListener(
            'submit',
            (ev) => {
                if (!this.needsConnection()) return;

                ev.preventDefault();
                ev.stopPropagation();
            },
            { capture: true },
        );
    }

    /**
     * @returns {TemplateResult|string}
     */
    renderModal() {
        return '';
    }

    /**
     * The header's close button, Escape and a click on the backdrop close the
     * modal, so by default it has no footer.
     * @returns {TemplateResult|string}
     */
    renderModalFooter() {
        return '';
    }

    render() {
        return tplModal(this, {
            onCancel: (/** @type {Event} */ ev) => this.#onCancel(ev),
            onClose: () => this.#onClose(),
        });
    }

    /**
     * @returns {string|TemplateResult}
     */
    getModalTitle() {
        // Intended to be overwritten
        return '';
    }

    /**
     * @param {Event} [ev]
     */
    switchTab(ev) {
        ev?.stopPropagation();
        ev?.preventDefault();
        this.tab = /** @type {HTMLElement} */ (ev.target).getAttribute('data-name');
        this.requestUpdate();
    }

    /**
     * @returns {boolean} Whether the modal is open.
     */
    isOpen() {
        return !!this.dialog?.open;
    }

    /**
     * Dispatches a lifecycle event under its Converse name and, for the
     * deprecation period, under Bootstrap's `*.bs.modal` name as well.
     * @param {'show'|'shown'|'hide'|'hidden'} name
     * @returns {boolean} False if a listener called `preventDefault()`.
     */
    #dispatch(name) {
        const options = { bubbles: true, cancelable: true };
        const converse_ok = this.dispatchEvent(new Event(`converse:modal:${name}`, options));
        const bs_ok = this.dispatchEvent(new Event(`${name}.bs.modal`, options));
        return converse_ok && bs_ok;
    }

    /**
     * Escape or the back gesture asked the dialog to close. It's closed
     * through `close()`, which finishes synchronously.
     * @param {Event} ev
     */
    #onCancel(ev) {
        ev.preventDefault();
        this.close();
    }

    /**
     * The dialog's `close` event, which fires asynchronously. Closes that
     * `close()` started have already been dealt with.
     */
    #onClose() {
        if (this.#closing) {
            this.#closing = false;
            return;
        }
        this.#dispatch('hide');
        this.#afterClose();
    }

    #afterClose() {
        const dialog = this.dialog;
        const return_value = dialog?.returnValue ?? '';
        if (dialog) dialog.returnValue = '';
        this.onClosed(return_value);
        this.#dispatch('hidden');

        const name = this.nodeName.toLowerCase();
        if (api.modal.get(name) === this) {
            api.modal.remove(name);
        } else {
            this.remove();
        }
    }

    /**
     * Called once the modal has closed, before the `hidden` event.
     * @param {string} _return_value - The value passed to `close()`, or an
     *  empty string if the user dismissed the modal.
     */
    onClosed(_return_value) {}

    /**
     * @param {string} [return_value] - Handed to `onClosed()`.
     */
    close(return_value) {
        if (!this.isOpen() || !this.#dispatch('hide')) return;

        this.#closing = true;
        this.dialog.close(return_value);
        this.#afterClose();
    }

    insertIntoDOM() {
        const container_el = document.querySelector('#converse-modals');
        if (!container_el) {
            // The #converse-modals container is part of the root view, so it's
            // absent only when Converse hasn't rendered yet or has been torn down
            // (e.g. between tests). insertIntoDOM is deferred via setTimeout, so it
            // can fire after teardown; bail out instead of throwing.
            log.debug('BaseModal.insertIntoDOM: #converse-modals not found, skipping insertion');
            return;
        }
        container_el.insertAdjacentElement('beforeend', this);
    }

    /**
     * @param {string|null} [message]
     * @param {'info'|'primary'|'secondary'|'danger'} type
     * @param {boolean} [is_ephemeral=true]
     */
    alert(message, type = 'primary', is_ephemeral = true) {
        this.state.set('alert', { message, type });
        if (is_ephemeral) {
            if (this.alertTimeout) {
                clearTimeout(this.alertTimeout);
            }
            this.alertTimeout = setTimeout(() => {
                this.state.set('alert', undefined);
            }, 5000);
        }
    }

    async show() {
        await this.initialized;
        // `api.modal.show()` may have given an open modal new properties,
        // such as a new `state`, which aren't reactive.
        this.requestUpdate();
        await this.updateComplete;
        const dialog = this.dialog;
        if (!dialog || dialog.open || !this.#dispatch('show')) return;

        dialog.showModal();
        this.#dispatch('shown');
    }
}

export default BaseModal;
