import { api, errors, log, u } from '@converse/headless';
import tplChooseProvider from './templates/choose_provider.js';
import { CustomElement } from 'shared/components/element.js';
import { __ } from 'i18n';
import { setActiveForm, fetchXMPPProviders } from './utils.js';

import './styles/register.scss';

const CHOOSE_PROVIDER = 0;
const FETCHING_FORM = 1;
const REGISTRATION_FORM = 2;
const REGISTRATION_FORM_ERROR = 3;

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

        const domain = api.settings.get('registration_domain');
        if (domain) {
            this.fetchRegistrationForm(domain);
        } else {
            this.status = CHOOSE_PROVIDER;
            // Fetch the XMPP providers list so autocomplete suggestions
            // are ready when the user starts typing.
            if (api.settings.get('xmpp_providers_url')) {
                fetchXMPPProviders().then((providers) => {
                    this.xmpp_providers = /** @type {string[]} */ (/** @type {unknown} */ (providers));
                });
            }
        }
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
        this.reset({ domain: domain_name.toLowerCase(), service_url });
        try {
            const form = await api.account.form.get({ domain: this.domain, service_url: service_url || undefined });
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
     * Shows the form the server sent.
     * @param {import('@converse/headless').RegistrationForm} form
     */
    renderRegistrationForm(form) {
        this.form = form;
        this.domain = form.domain;
        this.status = REGISTRATION_FORM;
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

        let jid;
        try {
            ({ jid } = await api.account.form.submit(this.form.id, values));
        } catch (e) {
            if (
                e instanceof errors.RegistrationError &&
                ['timeout', 'connection-failed', 'closed'].includes(e.condition)
            ) {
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
        this.reset();
    }

    /**
     * Shows the user why the server refused the registration, in its words
     * if it gave any.
     * @param {Error} e
     */
    reportError(e) {
        const { condition, text } = e instanceof errors.RegistrationError ? e : {};
        if (condition === 'conflict') {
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
        this.status = CHOOSE_PROVIDER;
    }
}

api.elements.define('converse-registration-form', RegistrationForm);

export default RegistrationForm;
