/**
 * @copyright 2022, the Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import CapsInfoCache from './collection.js';
import {
    addCapsNode,
    detectCapsOptimizationSupport,
    onDiscoEntityInfoReceived,
    onDiscoEntityInfoRequested,
    onParseMUCPresence,
    onParsePresence,
} from './utils.js';

const { Strophe } = converse.env;

Strophe.addNamespace('CAPS', 'http://jabber.org/protocol/caps');
Strophe.addNamespace('CAPS_OPTIMIZE', 'http://jabber.org/protocol/caps#optimize');

converse.plugins.add('converse-caps', {
    dependencies: ['converse-disco', 'converse-status'],

    initialize() {
        api.settings.extend({
            // Maximum number of verified capability entries kept in the
            // persistent cache. Past this, the least-recently-used entries are
            // evicted (they're cheap to re-fetch). Set to 0 to disable pruning
            // (unbounded cache).
            caps_cache_size: 3000,
            // The URI that identifies this client in its XEP-0115 caps node.
            caps_node: 'https://conversejs.org',
        });

        api.promises.add('capsInitialized');

        // Advertise XEP-0115 support in our own disco#info (XEP-0115 § 7).
        api.listen.on('addClientFeatures', () => api.disco.own.features.add(Strophe.NS.CAPS));

        // Opt in to XEP-0115 § 8.4 optimization for general presence, but
        // addCapsNode only actually optimizes broadcast presence (no `to`);
        // directed presence (probes, RAI, subscriptions) and MUC presence are
        // always annotated.
        api.listen.on('constructedPresence', (_, p) => addCapsNode(p, true));
        api.listen.on('constructedMUCPresence', (_, p) => addCapsNode(p));

        // Enrich incoming presence with the sender's advertised XEP-0115 caps,
        // and whether they make it a bot, so the roster handler stores them on
        // the sender's Resource.
        api.listen.on('parsePresence', onParsePresence);
        api.listen.on('parseMUCPresence', onParseMUCPresence);

        // On session end, reset the send-side optimization state, so the first
        // presence of the next session re-advertises our `<c/>` (XEP-0115 § 8.4).
        const onSessionEnd = () => {
            Object.assign(_converse.state, { caps_last_sent_ver: null, caps_optimize: false });
        };
        api.listen.on('will-reconnect', onSessionEnd);
        api.listen.on('clearSession', onSessionEnd);

        // Persistent cache of verified capabilities (ver -> disco#info). Unlike
        // the map above, the cached data survives reconnects, the session ending
        // and page reloads (its store is content-addressed by verification hash).
        // A fresh collection is created on each login so it binds to the current
        // session's storage backend; the persisted entries are then re-read.
        api.listen.on('connected', () => {
            Object.assign(_converse.state, { caps_cache: new CapsInfoCache(), caps_last_sent_ver: null });
            // Detect Caps Optimization support once per connection (§ 8.4).
            detectCapsOptimizationSupport();
        });

        // Disco integration (XEP-0115 §§ 5-6). disco fires these generic hooks;
        // we answer with cached caps to avoid a query, and verify+cache real
        // responses.
        api.listen.on('discoEntityInfoRequested', onDiscoEntityInfoRequested);
        api.listen.on('discoEntityInfoReceived', onDiscoEntityInfoReceived);
    },
});
