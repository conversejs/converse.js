import { html } from 'lit';
import { __ } from 'i18n';

/**
 * @param {import("../types").Field} f
 * @param {number} index
 */
function tplField(f, index) {
    return f.type === 'checkbox'
        ? html`<div class="form-check ${f.separate && index > 0 ? 'border-top mt-3 pt-3' : ''}">
              <input
                  name="${f.name}"
                  class="form-check-input"
                  type="checkbox"
                  id="${f.name}"
                  @change=${(/** @type {Event} */ ev) => {
                      f.value = /** @type {HTMLInputElement} */ (ev.target).checked ? 'on' : null;
                  }}
              />
              <label class="form-check-label text-break" for="${f.name}">${f.label}</label>
          </div>`
        : html`<div class="mb-3">
              <label class="form-label" for="${f.name}"> ${f.label || ''} </label>
              <input
                  type="text"
                  name="${f.name}"
                  class="${f.challenge_failed ? 'is-invalid' : ''} form-control"
                  ?required="${f.required}"
                  placeholder="${f.placeholder}"
                  id="${f.name}"
              />
              ${f.challenge_failed ? html`<div class="invalid-feedback">Please provide a valid input.</div>` : ''}
          </div>`;
}

/**
 * @param {import('../confirm').default} el
 */
export default (el) => {
    const first_msg = el.state.get('messages')?.[0];
    const subsequent_msgs = el.state.get('messages')?.slice(1) || [];
    const { confirm = __('Confirm'), cancel = __('Cancel') } = el.state.get('buttons') ?? {};
    return html`<form
        class="converse-form converse-form--modal confirm"
        action="#"
        @submit=${(/** @type {SubmitEvent} */ ev) => el.onConfirmation(ev)}
    >
        <div class="mb-3 lh-base text-break"><strong>${first_msg}</strong></div>
        <div class="mb-3 text-break">
            ${subsequent_msgs?.map(/** @param {string} msg */ (msg) => html`<p>${msg}</p>`)}
        </div>
        ${el.state.get('fields')?.map(tplField)}
        <div class="d-flex justify-content-end">
            <button type="submit" class="btn btn-primary me-2">${confirm}</button>
            <input type="button" class="btn btn-secondary" data-converse-dismiss value="${cancel}" />
        </div>
    </form>`;
};
