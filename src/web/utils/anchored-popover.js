import { u } from '@converse/headless';

import './anchored-popover.scss';

// Popover is Baseline 2025; older browsers get the polyfill, and only they load it.
if (!Object.hasOwn(HTMLElement.prototype, 'popover')) {
    import(/* webpackChunkName: "popover-polyfill" */ '@oddbird/popover-polyfill');
}

const SUPPORTS_ANCHOR_POSITIONING = globalThis.CSS?.supports?.('anchor-name', '--a') ?? false;

/**
 * For each placement, where anchor positioning puts the popover, and the
 * equivalent Popper placement for browsers without it.
 * @type {Record<import('./types').AnchoredPlacement, { area: string, popper: import('@popperjs/core').Placement }>}
 */
const PLACEMENTS = {
    // Below the anchor, from its start edge.
    'bottom-start': { area: 'block-end span-inline-end', popper: 'bottom-start' },
    // Below the anchor, up to its end edge.
    'bottom-end': { area: 'block-end span-inline-start', popper: 'bottom-end' },
    // Beside the anchor at its start, from its top edge.
    'left-start': { area: 'inline-start span-block-end', popper: 'left-start' },
    // Beside the anchor at its end, centred on it.
    'right': { area: 'inline-end', popper: 'right' },
};

/**
 * An element shown as a popover, in the top layer, next to the element that
 * anchors it. Unless it's a manual one, the browser closes it on Escape, on a
 * click outside and when another auto popover opens. It's placed with CSS anchor positioning,
 * flipping to stay in the viewport, or with Popper where that's missing.
 */
export default class AnchoredPopover {
    #anchor_name = `--anchor-${u.getUniqueId()}`;

    /** @type {import('@popperjs/core').Instance|null} */
    #popper = null;

    /**
     * @param {HTMLElement} el - The element to show as a popover.
     * @param {HTMLElement} anchor - The element it's placed next to.
     * @param {Object} options
     * @param {import('./types').AnchoredPlacement} options.placement
     * @param {() => void} [options.onClose] - Called when the browser closes it.
     * @param {HTMLButtonElement} [options.invoker] - The button that opens it,
     *  so that pressing it doesn't count as a click outside.
     * @param {boolean} [options.match_width] - Whether it takes the anchor's width.
     * @param {'auto'|'manual'} [options.type] - A `manual` popover is only
     *  shown and hidden by its owner, never closed by the browser.
     */
    constructor(el, anchor, { placement, onClose, invoker, match_width = false, type = 'auto' }) {
        this.el = el;
        this.anchor = anchor;
        this.placement = placement;
        this.match_width = match_width;

        // The attribute, not the `popover` property, which the polyfill
        // wouldn't see if it's still loading.
        el.setAttribute('popover', type);
        el.classList.add('anchored-popover');
        el.addEventListener('toggle', (ev) => {
            if (/** @type {ToggleEvent} */ (ev).newState === 'closed') {
                this.#destroyPopper();
                onClose?.();
            }
        });

        if (invoker) invoker.popoverTargetElement = el;

        // Popovers on the same anchor share its name, so that placing one
        // doesn't cut another loose.
        this.#anchor_name = anchor.style.getPropertyValue('anchor-name') || this.#anchor_name;
        anchor.style.setProperty('anchor-name', this.#anchor_name);
        el.style.setProperty('position-anchor', this.#anchor_name);
        el.style.setProperty('position-area', PLACEMENTS[placement].area);
        el.style.setProperty('position-try-fallbacks', 'flip-block, flip-inline, flip-block flip-inline');
        if (match_width && SUPPORTS_ANCHOR_POSITIONING) {
            el.style.setProperty('width', `anchor-size(${this.#anchor_name} width)`, 'important');
        }
    }

    /**
     * @returns {boolean}
     */
    get open() {
        return this.el.matches(':is(:popover-open, .\\:popover-open)');
    }

    show() {
        if (this.open || !this.el.isConnected) return;

        if (this.match_width && !SUPPORTS_ANCHOR_POSITIONING) {
            this.el.style.setProperty('width', `${this.anchor.getBoundingClientRect().width}px`, 'important');
        }
        this.el.showPopover?.();
        if (!SUPPORTS_ANCHOR_POSITIONING) this.#placeWithPopper();
    }

    hide() {
        if (this.open) this.el.hidePopover?.();
        this.#destroyPopper();
    }

    async #placeWithPopper() {
        const { createPopper } = await import(/* webpackChunkName: "popper" */ '@popperjs/core');
        if (!this.open || this.#popper) return;

        this.#popper = createPopper(this.anchor, this.el, {
            strategy: 'fixed',
            placement: PLACEMENTS[this.placement].popper,
            modifiers: [
                { name: 'flip' },
                { name: 'offset', options: { offset: [0, 4] } },
                // Placed with top and left, since an animated transform,
                // such as the reaction picker's, would override Popper's.
                { name: 'computeStyles', options: { gpuAcceleration: false } },
            ],
        });
    }

    #destroyPopper() {
        this.#popper?.destroy();
        this.#popper = null;
    }
}
