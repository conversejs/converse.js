import { html, nothing } from 'lit';
import { api } from '@converse/headless';
import { getChatStyle } from 'shared/chat/utils.js';
import { isLoggingIn } from 'shared/connection-state.js';
import tplSidebarResize from './sidebar-resize.js';

/**
 * @param {import('../controlbox').default} el
 */
function whenNotConnected(el) {
    const is_fullscreen = api.settings.get('view_mode') === 'fullscreen';
    const connecting = isLoggingIn();
    const view_mode = api.settings.get('view_mode');
    const show_bg = api.settings.get('show_background');

    return html`
        ${show_bg && view_mode === 'fullscreen' ? html`<converse-bg></converse-bg>` : ''}
        <converse-controlbox-buttons class="controlbox-padded"></converse-controlbox-buttons>
        <div class="controlbox-pane d-flex flex-column justify-content-between">
            ${
                connecting
                    ? html`<converse-spinner class="vertically-centered fade-in"></converse-spinner>`
                    : el.model.get('active-form') === 'register'
                      ? html`${is_fullscreen ? html`<converse-controlbox-navbar></converse-controlbox-navbar>` : ''}
                            <converse-brand-logo></converse-brand-logo>
                            <converse-pending-invitation></converse-pending-invitation>
                            <converse-registration-form class="fade-in rounded"></converse-registration-form>
                            ${is_fullscreen ? html`<converse-footer></converse-footer>` : ''} `
                      : html`${is_fullscreen ? html`<converse-controlbox-navbar></converse-controlbox-navbar>` : ''}
                            <converse-brand-logo></converse-brand-logo>
                            <converse-pending-invitation></converse-pending-invitation>
                            <converse-login-form
                                class="fade-in rounded"
                                reason="${el.model.get('session_end_reason') || nothing}"
                            ></converse-login-form>
                            ${is_fullscreen ? html`<converse-footer></converse-footer>` : ''} `
            }
        </div>
    `;
}

/**
 * @param {import('../controlbox').default} el
 */
export default (el) => {
    const style = getChatStyle(el.model);
    const resizable =
        el.model.get('connected') &&
        el.parentElement?.matches('converse-app-chat.converse-fullscreen:not(.converse-singleton)') &&
        !el.viewportMediaQuery.matches;
    // The controlbox lives inside the active app's subtree, so `getActive()`
    // always resolves to the app that rendered it. `renderControlbox` is
    // optional: an app may show the controlbox chrome (profile, login form)
    // without a pane, so only render the pane when the app provides one.
    const { renderControlbox } = api.apps.getActive();
    return html`<div class="flyout box-flyout" style="${style || nothing}">
            ${api.settings.get('view_mode') === 'overlayed' ? html`<converse-dragresize></converse-dragresize>` : ''}
            ${
                el.model.get('connected')
                    ? html`<converse-user-profile></converse-user-profile> ${
                              renderControlbox
                                  ? html`<div class="controlbox-pane">${renderControlbox()}</div>`
                                  : nothing
                          }`
                    : whenNotConnected(el)
            }
        </div>
        ${resizable ? tplSidebarResize() : nothing}`;
};
