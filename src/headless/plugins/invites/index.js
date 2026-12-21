/**
 * @description
 * Converse.js plugin which asks the server for invites, as specified in
 * XEP-0401 Ad-hoc Account Invitation Generation.
 * @copyright The Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import invites_api from './api.js';

const { Strophe } = converse.env;

Strophe.addNamespace('INVITE', 'urn:xmpp:invite');

converse.plugins.add('converse-invites', {
    dependencies: ['converse-adhoc'],

    initialize() {
        Object.assign(api, invites_api);
    },
});
