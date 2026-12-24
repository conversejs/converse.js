import { _converse, api, log } from '@converse/headless';
import { __ } from 'i18n';
import { showControlBox } from 'plugins/controlbox/utils.js';

export async function setActiveForm(value) {
    await api.waitUntil('controlBoxInitialized');

    const { chatboxes } = _converse.state;
    const controlbox = chatboxes.get('controlbox');
    controlbox.set({ 'active-form': value });
}

/**
 * The invite whose link was followed, until the registration form takes it.
 * It's kept here rather than on the controlbox, which is stored.
 * @type {import('./types.ts').Invite|null}
 */
let pending_invite = null;

/** @returns {import('./types.ts').Invite|null} */
export function takeInvite() {
    const invite = pending_invite;
    pending_invite = null;
    return invite;
}

/** @param {string} body */
function refuseInvite(body) {
    api.toast.show('registration-invite', { type: 'danger', body });
}

/** @returns {boolean} Whether there's a session, so that an invite was refused */
function refuseIfLoggedIn() {
    if (!api.connection.hasSession()) return false;

    refuseInvite(__('To register an account with this invite, log out first.'));
    return true;
}

/**
 * Drops an invite that no form took, because a login was under way that has
 * now succeeded.
 */
export function dropPendingInvite() {
    if (!takeInvite()) return;

    setActiveForm('login');
    refuseInvite(__('To register an account with this invite, log out first.'));
}

/**
 * Opens the registration form with an invite filled in.
 * @param {import('./types.ts').Invite} invite
 */
export async function openInvite(invite) {
    if (!api.settings.get('allow_registration')) {
        refuseInvite(__("You can't register an account here."));
        return;
    }
    // Only then is it known whether a page load resumed a session.
    await api.waitUntil('initialized');
    if (refuseIfLoggedIn()) return;

    // Any page can link here, so don't connect to a server of its choosing unasked.
    if (invite.domain && !api.settings.get('registration_domain')) {
        const question = __('Do you want to register an account on %1$s?', invite.domain);
        if (!(await api.confirm(__('Confirm'), question))) return;
        // A login under way may have succeeded meanwhile.
        if (refuseIfLoggedIn()) return;
    }
    pending_invite = invite;
    // First, since in overlayed mode a closed control box isn't in the page.
    await api.waitUntil('chatBoxViewsInitialized');
    showControlBox();
    await setActiveForm('register');
    // For a form that's open already. One that opens now takes the invite itself.
    _converse.state.chatboxes.get('controlbox').trigger('registrationInvite');
}

const INVITE_HASH = /^#converse\/register\?(.*)$/;

/**
 * The token of an invite link (`#converse/register?token=TOKEN`), if the hash is one.
 * @param {string} hash
 * @returns {string|null}
 */
function getTokenFromHash(hash) {
    const query = hash.match(INVITE_HASH)?.[1];
    // A token has no spaces, so a "+" is one that wasn't escaped.
    return query ? new URLSearchParams(query.replaceAll('+', '%2B')).get('token') : null;
}

export function routeToForm(event) {
    const token = getTokenFromHash(location.hash);
    if (token) {
        event?.preventDefault();
        // Out of the address bar and the history, where others may see it.
        history.replaceState(history.state, '', `${location.pathname}${location.search}`);
        openInvite({ token });
    } else if (location.hash === '#converse/login') {
        event?.preventDefault();
        setActiveForm('login');
    } else if (location.hash === '#converse/register') {
        event?.preventDefault();
        setActiveForm('register');
    }
}

/** @type {Promise<import('./types.ts').XMPPProvider[]>|null} */
let providers_fetch_promise = null;

/**
 * @param {string} url
 * @returns {Promise<import('./types.ts').XMPPProvider[]>}
 */
async function fetchProviderData(url) {
    try {
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        if (Array.isArray(data)) {
            const providers = data
                .map((item) => (typeof item === 'string' ? { jid: item, category: '' } : item))
                .filter((item) => item.jid);
            log.debug(`Fetched ${providers.length} XMPP providers`);
            return providers;
        }
        return [];
    } catch (err) {
        log.warn(`Failed to fetch XMPP providers from ${url}: ${/** @type {Error} */ (err).message}`);
        return [];
    }
}

/**
 * Fetches the list of XMPP providers from the configured URL.
 * The list is cached after the first successful fetch.
 * @returns {Promise<import('./types.ts').XMPPProvider[]>} - Array of provider objects
 */
export async function fetchXMPPProviders() {
    if (providers_fetch_promise) return providers_fetch_promise;

    const url = api.settings.get('xmpp_providers_url');
    if (!url) return [];

    providers_fetch_promise = fetchProviderData(url);
    return providers_fetch_promise;
}
