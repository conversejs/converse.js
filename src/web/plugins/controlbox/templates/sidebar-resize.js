import { html } from 'lit';
import { __ } from 'i18n';

const MIN = 15;
const MAX = 50;

/**
 * The sidebar and each chat have absolutely positioned flyouts. Give them
 * complementary widths even if there is no open chat yet.
 * @param {HTMLElement} handle
 * @param {number} percentage
 */
function resize(handle, percentage) {
    const width = Math.max(MIN, Math.min(MAX, percentage));
    const sidebar = /** @type {import('../controlbox').default} */ (handle.closest('converse-controlbox'));
    sidebar.model.set('sidebar_width', width);
}

/** @param {PointerEvent} ev */
function startResize(ev) {
    if (ev.button !== 0 || !ev.isPrimary) return;
    const handle = /** @type {HTMLElement} */ (ev.currentTarget);
    // A native drag of the roster link under the pointer would cancel capture.
    ev.preventDefault();
    // Dragging after typing would otherwise leave a focus ring around the handle.
    handle.focus({ preventScroll: true, focusVisible: false });
    handle.setPointerCapture(ev.pointerId);
}

/** @param {PointerEvent} ev */
function drag(ev) {
    const handle = /** @type {HTMLElement} */ (ev.currentTarget);
    if (!handle.hasPointerCapture(ev.pointerId)) return;
    const app = /** @type {HTMLElement} */ (handle.closest('converse-app-chat'));
    const { left, right, width } = app.getBoundingClientRect();
    const distance = getComputedStyle(app).direction === 'rtl' ? right - ev.clientX : ev.clientX - left;
    resize(handle, (100 * distance) / width);
}

/** @param {KeyboardEvent} ev */
function onKeyDown(ev) {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    const handle = /** @type {HTMLElement} */ (ev.currentTarget);
    const app = /** @type {HTMLElement} */ (handle.closest('converse-app-chat'));
    const rtl = getComputedStyle(app).direction === 'rtl';
    const step = (ev.key === 'ArrowRight') !== rtl ? 2 : -2;
    const sidebar = handle.closest('#controlbox');
    resize(handle, (100 * sidebar.clientWidth) / app.clientWidth + step);
}

export default () =>
    html`<div
        class="sidebar-resizer"
        role="separator"
        aria-label="${__('Resize sidebar')}"
        aria-orientation="vertical"
        aria-valuemin="${MIN}"
        aria-valuemax="${MAX}"
        tabindex="0"
        @pointerdown=${startResize}
        @pointermove=${drag}
        @keydown=${onKeyDown}
    ></div>`;
