import { log } from '@converse/headless';
import { CustomElement } from './element.js';
import AnchoredPopover from 'utils/anchored-popover.js';
import { isComposing } from 'utils/keyboard.js';

/**
 * A button and the menu it opens. The menu is the element with the class
 * `dropdown-menu`, and the button the first `<button>`.
 *
 * The menu is shown as a popover, in the top layer, where no scrolling
 * container can clip it, and the browser closes it on Escape, on a click
 * outside and when another menu opens. It opens below the button, or beside it
 * at its start for a dropdown with the class `dropstart`, and flips to stay in
 * the viewport.
 *
 * The menu and the button get the class `show` while the menu is open, and
 * `converse:dropdown:show` and `converse:dropdown:hide` are dispatched.
 */
export default class DropdownBase extends CustomElement {
    /** @type {AnchoredPopover|null} */
    #popover = null;

    /**
     * @param {import('lit').PropertyValues} changed
     */
    firstUpdated(changed) {
        super.firstUpdated(changed);
        this.menu = /** @type { HTMLElement|null} */ (this.querySelector('.dropdown-menu'));
        this.button = /** @type {HTMLButtonElement} */ (this.querySelector('button'));

        // Not removed on disconnect: this only runs once, while the element is
        // reconnected with the same button whenever it's moved in the DOM.
        this.button.addEventListener('click', (ev) => {
            // Also stops the button's own popover toggling, so that the menu
            // is shown through show() and hide().
            ev.preventDefault();
            ev.stopPropagation();
            this.toggle();
        });
    }

    connectedCallback() {
        super.connectedCallback();
        this.addEventListener('keydown', this.#onKeyDown);
        this.registerEvents();
    }

    disconnectedCallback() {
        this.removeEventListener('keydown', this.#onKeyDown);
        // The browser closes a menu that's moved without telling us, and it
        // would otherwise still count as open once reconnected.
        if (this.menu) this.hide();
        this.unregisterEvents();
        super.disconnectedCallback();
    }

    /**
     * Override in subclass to register event listeners.
     * Called automatically from connectedCallback().
     */
    registerEvents() {}

    /**
     * Override in subclass to unregister event listeners.
     * Called automatically from disconnectedCallback().
     */
    unregisterEvents() {}

    /** Toggle the dropdown's visibility */
    toggle() {
        if (!this.menu) {
            log.error('DropdownBase.toggle called but this.menu is not set');
            return;
        }
        return this.menu.classList.contains('show') ? this.hide() : this.show();
    }

    /** Show the dropdown */
    show() {
        const menu = this.menu;
        if (!menu) {
            log.error('DropdownBase.show called but this.menu is not set');
            return;
        }
        if (menu.classList.contains('show')) return;

        this.button?.classList.add('show');
        this.button?.setAttribute('aria-expanded', 'true');
        menu.classList.add('show');
        this.#getPopover(menu).show();

        this.dispatchEvent(new CustomEvent('converse:dropdown:show', { bubbles: true }));
    }

    /** Hide the dropdown */
    hide() {
        const menu = this.menu;
        if (!menu) {
            log.error('DropdownBase.hide called but this.menu is not set');
            return;
        }
        if (!menu.classList.contains('show')) return;

        this.button?.setAttribute('aria-expanded', 'false');
        this.button?.classList.remove('show');
        menu.classList.remove('show');
        this.#popover?.hide();

        this.dispatchEvent(new CustomEvent('converse:dropdown:hide', { bubbles: true }));
    }

    /**
     * What the menu is placed against. Override to place it against something
     * other than the button, and optionally to give it that element's width.
     * @returns {{ anchor: HTMLElement, match_width?: boolean }}
     */
    getMenuAnchor() {
        return { anchor: this.button };
    }

    /**
     * Made when the menu is first shown, since subclasses may draw the menu
     * late or replace it.
     * @param {HTMLElement} menu
     * @returns {AnchoredPopover}
     */
    #getPopover(menu) {
        if (this.#popover?.el !== menu) {
            const { anchor, match_width } = this.getMenuAnchor();
            this.#popover = new AnchoredPopover(menu, anchor, {
                placement: this.classList.contains('dropstart') ? 'left-start' : 'bottom-start',
                // The browser closed it: Escape, a click outside or another menu opening.
                onClose: () => menu === this.menu && this.hide(),
                invoker: this.button,
                match_width,
            });
        }
        return this.#popover;
    }

    /**
     * The Escape which cancels an IME conversion mustn't close the menu.
     * @param {KeyboardEvent} ev
     */
    #onKeyDown = (ev) => {
        if (ev.key === 'Escape' && isComposing(ev)) ev.preventDefault();
    };
}
