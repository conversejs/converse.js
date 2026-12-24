import { _converse, api, converse, errors, log, u } from '@converse/headless';
import tplChooseProvider from './templates/choose_provider.js';
import { CustomElement } from 'shared/components/element.js';
import { __ } from 'i18n';
import { setActiveForm, fetchXMPPProviders, takeInvite } from './utils.js';

import './styles/register.scss';

const { Strophe } = converse.env;

const CHOOSE_PROVIDER = 0;
const FETCHING_FORM = 1;
const REGISTRATION_FORM = 2;
const REGISTRATION_FORM_ERROR = 3;

/** @param {import('@converse/headless').RegistrationForm} form */
const hasUsernameField = (form) => form.fields.some((f) => f.var === 'username');

class RegistrationForm extends CustomElement {
    static get properties() {
        return {
            status: { type: String },
            domain: { type: String },
            service_url: { type: String },
            alert_message: { type: String },
            alert_type: { type: String },
            xmpp_providers: { type: Array },
            expanded_provider: { type: String },
            invite: { type: Object },
            token_error: { type: String },
            show_manual_registration_domain: { type: Boolean },
        };
    }

    constructor() {
        super();
        /** @type {import('@converse/headless').RegistrationForm|null} The form the server sent, once fetched */
        this.form = null;
        /** Counts the fetches, so that the answer to one that was overtaken is dropped. */
        this.fetches = 0;
        this.domain = null;
        /** @type {Partial<import('./types.ts').Invite>|null} The invite to register with, from a link or as typed */
        this.invite = null;
        /** @type {string|null} The code from the invite link, until the server refuses it */
        this.link_token = null;
        /** Why the server refused the invite code, shown at its field. */
        this.token_error = '';
        this.alert_type = 'info';
        /** @type {string[]} */
        this.xmpp_providers = [];
        this.expanded_provider = null;
        this.show_manual_registration_domain = false;
        this.setErrorMessage = /** @param {string} m */ (m) => this.setMessage(m, 'danger');
        this.setFeedbackMessage = /** @param {string} m */ (m) => this.setMessage(m, 'info');
    }

    initialize() {
        this.reset();

        const settings = api.settings.get();
        this.listenTo(settings, 'change:show_connection_url_input', () => this.requestUpdate());

        const controlbox = _converse.state.chatboxes.get('controlbox');
        this.listenTo(controlbox, 'registrationInvite', () => {
            const invite = takeInvite();
            if (invite) this.start(invite);
        });

        if (!api.settings.get('registration_domain') && api.settings.get('xmpp_providers_url')) {
            // Fetch the XMPP providers list so autocomplete suggestions
            // are ready when the user starts typing.
            fetchXMPPProviders().then((providers) => {
                this.xmpp_providers = /** @type {string[]} */ (/** @type {unknown} */ (providers));
            });
        }
        this.start(takeInvite());
    }

    /**
     * Fetches the form of the only domain there is to register on, or else
     * lets the user choose a provider.
     * @param {import('./types.ts').Invite|null} invite
     */
    start(invite) {
        const registration_domain = api.settings.get('registration_domain')?.toLowerCase();
        this.setFeedbackMessage('');
        if (registration_domain && invite?.domain && invite.domain !== registration_domain) {
            this.setErrorMessage(
                __(
                    'This invite is for %1$s, but here you can only register on %2$s.',
                    invite.domain,
                    registration_domain,
                ),
            );
            invite = null;
        }
        this.invite = invite;
        this.link_token = invite?.token ?? null;
        const domain = registration_domain || invite?.domain;
        if (domain) {
            this.fetchRegistrationForm(domain);
        } else {
            this.closeForm();
            this.status = CHOOSE_PROVIDER;
        }
    }

    /**
     * Whether the invite code in use is the one from the link that was followed.
     * @returns {boolean}
     */
    isTokenFromLink() {
        return !!this.link_token && this.invite?.token === this.link_token;
    }

    /**
     * Whether the username is the invite's, which the user can't change
     * (XEP-0445). It no longer is once they use another code or none.
     * @returns {boolean}
     */
    isUsernameFixed() {
        return !!(this.form?.invites && this.invite?.username && this.isTokenFromLink());
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        this.closeForm();
    }

    render() {
        return tplChooseProvider(this);
    }

    /**
     * @param {string} message
     * @param {'info'|'danger'} type
     */
    setMessage(message, type) {
        this.alert_type = type;
        this.alert_message = message;
    }

    /**
     * @param {Object} [settings]
     */
    reset(settings) {
        const defaults = {
            form: null,
            domain: null,
        };
        Object.assign(this, defaults);
        if (settings) Object.assign(this, settings);
    }

    /** Closes the fetched form, if any, and drops any fetch under way. */
    closeForm() {
        this.fetches++;
        if (this.form) api.account.form.close(this.form.id);
        this.form = null;
    }

    /**
     * Event handler when the #converse-register form is submitted.
     * Depending on the available input fields, we delegate to other methods.
     * @param {Event} ev
     */
    onFormSubmission(ev) {
        ev?.preventDefault?.();
        const form = /** @type {HTMLFormElement} */ (ev.target);

        const domain_input = /** @type {HTMLInputElement} */ (form.querySelector('input[name=domain]'));
        if (domain_input === null) {
            this.submitRegistrationForm(form);
        } else {
            this.onProviderChosen(form);
        }
    }

    /**
     * Called when a user clicks a provider from the categorized provider list.
     * Sets the domain and immediately fetches the registration form.
     * @param {string} jid - The provider's JID (domain)
     */
    onProviderSelected(jid) {
        if (jid) {
            this.fetchRegistrationForm(jid.trim());
        }
    }

    /**
     * Toggles the manual registration-domain disclosure shown beneath the
     * categorized provider list.
     * @param {Event} ev
     */
    toggleManualRegistrationDomain(ev) {
        ev?.preventDefault?.();
        this.show_manual_registration_domain = !this.show_manual_registration_domain;
    }

    /**
     * Toggles the expanded detail panel for a provider row.
     * @param {Event} ev
     * @param {string} jid - The provider's JID (domain)
     */
    onToggleProviderDetails(ev, jid) {
        ev?.preventDefault?.();
        this.expanded_provider = this.expanded_provider === jid ? null : jid;
    }

    /**
     * Callback method that gets called when the user has chosen an XMPP provider
     * @param {HTMLFormElement} form - The form that was submitted
     */
    onProviderChosen(form) {
        const domain = /** @type {HTMLInputElement} */ (form.querySelector('input[name=domain]'))?.value;
        if (domain) {
            const form_data = new FormData(form);
            let service_url = null;
            if (api.settings.get('show_connection_url_input')) {
                service_url = /** @type {string} */ (form_data.get('connection-url'));
                // Kept in the settings too, for logging in once registered.
                if (service_url.startsWith('wss:')) {
                    api.settings.set('websocket_url', service_url);
                } else if (service_url.startsWith('https:')) {
                    api.settings.set('bosh_service_url', service_url);
                } else {
                    this.alert_message = __('Invalid connection URL, only HTTPS and WSS accepted');
                    this.alert_type = 'danger';
                    this.status = CHOOSE_PROVIDER;
                    this.requestUpdate();
                    return;
                }
            }
            this.fetchRegistrationForm(domain.trim(), service_url?.trim());
        } else {
            this.status = CHOOSE_PROVIDER;
        }
    }

    /**
     * Fetch a registration form from the requested domain
     * @param {string} domain_name - XMPP server domain
     * @param {string|null} [service_url]
     */
    async fetchRegistrationForm(domain_name, service_url) {
        this.closeForm();
        const fetch = this.fetches;
        // Overtaken by another fetch or a change of provider, or the element is gone.
        const stale = () => fetch !== this.fetches || !this.isConnected;
        this.status = FETCHING_FORM;
        // The user may have typed a whole address.
        this.reset({ domain: Strophe.getDomainFromJid(domain_name).toLowerCase(), service_url });
        this.token_error = '';
        // An invite is only for the server it's from.
        if (this.invite?.domain && this.invite.domain !== this.domain) this.invite = null;
        try {
            const options = { domain: this.domain, service_url: service_url || undefined };
            const { token } = this.invite ?? {};
            let form = await api.account.form.get(options);
            if (token && form.invites && !hasUsernameField(form) && !stale()) {
                form = await this.fetchFormWithToken(form, { ...options, token });
            }
            if (stale()) {
                api.account.form.close(form.id);
                return;
            }
            this.renderRegistrationForm(form);
        } catch (e) {
            if (!stale()) this.onFetchFailed(/** @type {Error} */ (e));
        }
    }

    /**
     * Fetches the form again with the invite code, for a server that only
     * sends the fields to someone who was invited, and otherwise a link to
     * its website (such as ejabberd with a `redirect_url`).
     * @param {import('@converse/headless').RegistrationForm} form - The one without the fields
     * @param {import('@converse/headless').RegistrationFormOptions} options - With the code
     * @returns {Promise<import('@converse/headless').RegistrationForm>} The same form, if the code was refused
     */
    async fetchFormWithToken(form, options) {
        try {
            const invited_form = await api.account.form.get(options);
            api.account.form.close(form.id);
            return invited_form;
        } catch (e) {
            if (e instanceof errors.RegistrationError && e.condition === 'invalid-token') {
                this.onTokenRefused(e);
                return form;
            }
            api.account.form.close(form.id);
            throw e;
        }
    }

    /**
     * Shows at its field why the server refused the invite code.
     * @param {{ text?: string }} e
     */
    onTokenRefused({ text }) {
        this.link_token = null;
        this.token_error = text || __("The provider didn't accept this invite code.");
    }

    /**
     * Shows the form the server sent.
     * @param {import('@converse/headless').RegistrationForm} form
     */
    renderRegistrationForm(form) {
        this.form = form;
        this.domain = form.domain;
        this.status = REGISTRATION_FORM;
        if (this.invite?.token && !form.invites) {
            this.setFeedbackMessage(__("This provider doesn't take invite codes, so yours won't be used."));
        }
    }

    /**
     * @param {Error} e - Why the form couldn't be fetched
     */
    onFetchFailed(e) {
        const condition = e instanceof errors.RegistrationError ? e.condition : undefined;
        log.warn(`converse-register: couldn't fetch the registration form: ${e.message}`);
        if (condition === 'no-service-url') {
            // So that the user can give one.
            api.settings.set('show_connection_url_input', true);
            this.setErrorMessage(__('Could not automatically determine a connection URL'));
        } else if (condition === 'unsupported') {
            this.setErrorMessage(
                __(
                    'Sorry, the given provider does not support in ' +
                        'band account registration. Please try with a ' +
                        'different provider.',
                ),
            );
        } else if (condition === 'connection-failed' || condition === 'timeout') {
            this.setErrorMessage(__("Sorry, we're unable to connect to your chosen provider."));
        } else {
            this.reportError(e);
        }
        this.status = api.settings.get('registration_domain') ? REGISTRATION_FORM_ERROR : CHOOSE_PROVIDER;
    }

    /**
     * Handler, when the user submits the registration form.
     * Provides form error feedback or starts the registration process.
     * @method _converse.RegistrationForm#submitRegistrationForm
     * @param {HTMLFormElement} form - The HTML form that was submitted
     */
    async submitRegistrationForm(form) {
        if (!this.form) return;
        const inputs = /** @type {(HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement)[]} */ (
            Array.from(form.querySelectorAll('input, textarea, select')).filter(
                (el) => el.getAttribute('name') && !['button', 'submit'].includes(el.getAttribute('type')),
            )
        );
        /** @type {Record<string, string|string[]>} */
        const values = Object.fromEntries(inputs.map((el) => [el.getAttribute('name'), u.getFieldValue(el)]));
        const token_input = /** @type {HTMLInputElement|null} */ (form.querySelector('.invite-code'));
        const token = token_input?.value.trim() || undefined;
        // Kept for when the form has to be fetched again.
        if (token_input) this.invite = { ...this.invite, domain: this.domain, token };
        this.token_error = '';
        if (token && !hasUsernameField(this.form)) {
            this.fetchRegistrationForm(this.domain, this.service_url);
            return;
        }

        const { id } = this.form;
        let jid;
        try {
            ({ jid } = await api.account.form.submit(id, values, { token }));
        } catch (e) {
            // The form was left meanwhile, for another provider or invite.
            if (this.form?.id !== id) return;

            const { condition, text } = e instanceof errors.RegistrationError ? e : {};
            if (condition === 'invalid-token') {
                this.setErrorMessage('');
                this.onTokenRefused({ text });
                token_input?.focus();
            } else if (condition === 'not-allowed' && token_input && !token) {
                this.reportError(/** @type {Error} */ (e));
                this.token_error = __('You may need an invite code to register with this provider.');
                token_input.focus();
            } else if (['timeout', 'connection-failed', 'closed'].includes(condition)) {
                // The form went with its connection: fetch a new one.
                // If that fails too, its own message replaces this one.
                this.form = null;
                this.setErrorMessage(__('The connection to the provider was lost. Please try again.'));
                this.fetchRegistrationForm(this.domain, this.service_url);
            } else {
                // The form stays open, for the user to change what the server refused.
                this.reportError(/** @type {Error} */ (e));
            }
            return;
        }
        this.form = null;
        this.onRegistered(jid, /** @type {string} */ (values.password));
    }

    /**
     * @param {string} jid - The account registered
     * @param {string} [password]
     */
    onRegistered(jid, password) {
        log.debug('Registered successfully.');
        if (['#converse/login', '#converse/register'].includes(window.location.hash)) {
            history.replaceState(history.state, '', `${location.pathname}${location.search}`);
        }
        setActiveForm('login');
        if (password) {
            this.setFeedbackMessage(__('Now logging you in'));
            api.user.login(jid, password);
        } else {
            this.setFeedbackMessage(__('Registered successfully'));
        }
        this.reset({ invite: null });
    }

    /**
     * Shows the user why the server refused the registration, in its words
     * if it gave any.
     * @param {Error} e
     */
    reportError(e) {
        const { condition, text } = e instanceof errors.RegistrationError ? e : {};
        if (condition === 'conflict' && this.isUsernameFixed()) {
            this.setErrorMessage(`${__('Registration failed.')} ${__('The username of this invite is taken.')}`);
        } else if (condition === 'conflict') {
            this.setErrorMessage(`${__('Registration failed.')} ${__('Please try a different username.')}`);
        } else if (text) {
            this.setErrorMessage(`${__('Registration failed.')}\n${text}`);
        } else {
            this.setErrorMessage(
                __(
                    'The provider rejected your registration attempt. ' +
                        'Please check the values you entered for correctness.',
                ),
            );
        }
    }

    /**
     * @param {Event} ev
     */
    renderProviderChoiceForm(ev) {
        ev?.preventDefault?.();
        this.closeForm();
        // What it says is about the provider left behind.
        this.setFeedbackMessage('');
        this.status = CHOOSE_PROVIDER;
    }
}

api.elements.define('converse-registration-form', RegistrationForm);

export default RegistrationForm;
