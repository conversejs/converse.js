import { html } from 'lit';
import { api, u } from '@converse/headless';
import { CustomElement } from 'shared/components/element.js';
import AnchoredPopover from 'utils/anchored-popover.js';

import './styles/popover.scss';

/**
 * An info button with a hint, shown in a popover while the button has focus.
 */
class Popover extends CustomElement {
    static get properties() {
        return {
            title: { type: String },
            text: { type: String },
        };
    }

    /** @type {AnchoredPopover|null} */
    #hint = null;

    #hint_id = u.getUniqueId();

    constructor() {
        super();
        this.title = null;
        this.text = null;
    }

    /**
     * @param {import("lit").PropertyValues} changedProperties
     */
    firstUpdated(changedProperties) {
        super.firstUpdated(changedProperties);
        this.#hint = new AnchoredPopover(this.querySelector('.popover'), this.querySelector('button'), {
            placement: 'right',
            // Focus shows it and blur hides it. As an auto popover, the click
            // that focuses the button would also dismiss it.
            type: 'manual',
        });
    }

    render() {
        return html`<button
                type="button"
                class="btn p-0"
                aria-label="${this.title}"
                aria-describedby="${this.#hint_id}"
                @focus=${() => this.#hint?.show()}
                @blur=${() => this.#hint?.hide()}
            >
                <converse-icon class="fa fa-info-circle" size="1.2em"></converse-icon>
            </button>
            <div class="popover" id="${this.#hint_id}" role="tooltip">
                <h3 class="popover-header">${this.title}</h3>
                <div class="popover-body">${this.text}</div>
            </div>`;
    }
}

api.elements.define('converse-popover', Popover);

export default Popover;
