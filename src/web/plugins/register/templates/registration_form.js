import { html, nothing } from 'lit';
import { api, u } from '@converse/headless';
import { __ } from 'i18n';
import tplFormUrl from 'templates/form_url.js';
import tplSwitchForm from './switch_form.js';

/**
 * @param {import('../form').default} el
 */
function tplInviteCode(el) {
    const { token_error } = el;
    // Whoever followed an invite link needs no hint about where the code is from.
    const help = token_error || (el.isTokenFromLink() ? '' : __('Only needed if your provider asks for one.'));
    return html`<div class="mb-3">
        <label for="converse-invite-code" class="form-label">${__('Invite code')}</label>
        <input
            id="converse-invite-code"
            class="invite-code form-control ${token_error ? 'is-invalid' : ''}"
            type="text"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            value="${el.invite?.token ?? ''}"
            aria-invalid="${token_error ? 'true' : 'false'}"
            aria-describedby="${help ? 'converse-invite-code-help' : nothing}"
        />
        ${
            help
                ? html`<div
                      id="converse-invite-code-help"
                      class="${token_error ? 'invalid-feedback' : 'form-text text-muted'}"
                  >
                      ${help}
                  </div>`
                : ''
        }
    </div>`;
}

/**
 * The form's fields, with the username filled in if the invite is for one. It
 * can only be changed once that invite is no longer the one in use.
 * @param {import('../form').default} el
 */
function getFields(el) {
    const username = el.invite?.username;
    return el.form?.fields.map((f) =>
        username && f.var === 'username' ? { ...f, value: username, readonly: el.isUsernameFixed() } : f,
    );
}

/**
 * @param {import('../form').default} el
 */
export default (el) => {
    const i18n_choose_provider = __('Choose a different provider');
    const i18n_legend = __('Account Registration:');
    const i18n_register = __('Register');
    const registration_domain = api.settings.get('registration_domain');

    return html`
        <form
            id="converse-register"
            class="converse-form rounded"
            @submit=${(/** @type {Event} */ ev) => el.onFormSubmission(ev)}
        >
            <legend class="col-form-label">${i18n_legend} ${el.domain}</legend>
            <p class="title">${el.form?.title ?? ''}</p>
            <p class="form-help instructions">${el.form?.instructions ?? ''}</p>
            <div class="form-errors hidden"></div>
            ${getFields(el)?.map((f) => u.xFormField2TemplateResult(f, { domain: el.domain }))}
            ${el.form?.invites ? tplInviteCode(el) : ''}
            ${el.form?.urls.map((url) => tplFormUrl({ label: '', value: url }))}

            <fieldset class="buttons form-group">
                ${el.form ? html` <input type="submit" class="btn btn-primary" value="${i18n_register}" /> ` : ''}
                ${
                    registration_domain
                        ? ''
                        : html`
                              <input
                                  type="button"
                                  class="btn btn-secondary button-cancel"
                                  value="${i18n_choose_provider}"
                                  @click=${(/** @type {Event} */ ev) => el.renderProviderChoiceForm(ev)}
                              />
                          `
                }
                ${tplSwitchForm()}
            </fieldset>
        </form>
    `;
};
