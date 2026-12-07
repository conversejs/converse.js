/**
 * @description
 * Converse.js plugin which registers accounts with in-band registration, as
 * specified in XEP-0077, with an invite token as XEP-0445 specifies.
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import registration_api from './api.js';

const { Strophe } = converse.env;

Strophe.addNamespace('REGISTER', 'jabber:iq:register');

converse.plugins.add('converse-registration', {
    initialize() {
        Object.assign(api, registration_api);
    },
});
