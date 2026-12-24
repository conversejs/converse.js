/**
 * @description
 * This is a Converse.js plugin which adds a form for in-band registration,
 * as specified in XEP-0077, on top of headless's `api.account.form`.
 * @copyright 2022, the Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import { _converse, api, converse } from '@converse/headless';
import { __ } from 'i18n';
import { dropPendingInvite, openInvite, routeToForm } from './utils.js';
import RegistrationForm from './form.js';
import RegisterLink from './register_link.js';

converse.plugins.add('converse-register', {
    // The protocol is headless's (converse-registration): this plugin is its form.
    dependencies: ['converse-controlbox', 'converse-registration'],

    enabled() {
        return true;
    },

    initialize() {
        api.settings.extend({
            allow_registration: true,
            domain_placeholder: __(' e.g. conversejs.org'), // Placeholder text shown in the domain input on the registration form
            providers_link: 'https://providers.xmpp.net/', // Link to XMPP providers shown on registration page
            registration_domain: '',
            xmpp_providers_url: 'https://data.xmpp.net/providers/v2/providers-B.json', // URL to fetch XMPP provider suggestions
        });

        const exports = { RegisterLink, RegistrationForm };
        Object.assign(_converse.exports, exports);

        routeToForm();
        addEventListener('hashchange', routeToForm);

        // From an `xmpp:` link that invites someone to register.
        api.listen.on('openRegistrationForm', openInvite);
        api.listen.on('connected', dropPendingInvite);
    },
});
