import log from '@converse/log';
import sizzle from '#sizzle';
import { Strophe } from 'strophe.js';
import { settings_api } from '../settings/api.js';

export function generateResource() {
    return `/${settings_api.get('resource_prefix')}${Math.floor(Math.random() * 139749528).toString()}`;
}

export function setStropheLogLevel() {
    const level = settings_api.get('loglevel');
    Strophe.setLogLevel(Strophe.LogLevel[level.toUpperCase()]);
}

export function getConnectionServiceURL() {
    if (('WebSocket' in globalThis || 'MozWebSocket' in globalThis) && settings_api.get('websocket_url')) {
        return settings_api.get('websocket_url');
    } else if (settings_api.get('bosh_service_url')) {
        return settings_api.get('bosh_service_url');
    }
    return '';
}

/**
 * Looks up the websocket and BOSH URLs that a domain advertises in its
 * host-meta file, as XEP-0156 specifies. Only secure ones are returned.
 * @param {string} domain
 * @returns {Promise<{ websocket: string[], bosh: string[] }>} Each empty if
 *  the domain advertises none, or the lookup failed.
 */
export async function fetchConnectionMethods(domain) {
    const none = { websocket: [], bosh: [] };
    const url = `https://${domain}/.well-known/host-meta`;
    let xrd;
    try {
        const timeout = settings_api.get('connect_timeout');
        const response = await fetch(url, {
            mode: /** @type {RequestMode} */ ('cors'),
            headers: { Accept: 'application/xrd+xml, text/xml' },
            // A server that's down, or starting, may take the request and never
            // answer it, or send the headers and never the body.
            signal: timeout ? AbortSignal.timeout(timeout) : undefined,
        });
        if (response.status < 200 || response.status >= 400) {
            log.info('Could not discover XEP-0156 connection methods');
            return none;
        }
        const text = await response.text();
        xrd = new DOMParser().parseFromString(text, 'text/xml').firstElementChild;
    } catch (e) {
        log.info(`Failed to discover alternative connection methods at ${url}`);
        log.error(e);
        return none;
    }
    if (xrd?.nodeName != 'XRD' || xrd.namespaceURI != 'http://docs.oasis-open.org/ns/xri/xrd-1.0') {
        log.info('Could not discover XEP-0156 connection methods');
        return none;
    }
    /** @param {string} rel */
    const hrefs = (rel) => sizzle(`Link[rel="${rel}"]`, xrd).map((el) => el.getAttribute('href'));
    const methods = {
        websocket: hrefs('urn:xmpp:alt-connections:websocket').filter((uri) => uri?.startsWith('wss:')),
        bosh: hrefs('urn:xmpp:alt-connections:xbosh').filter((uri) => uri?.startsWith('https:')),
    };
    if (methods.websocket.length === 0 && methods.bosh.length === 0) {
        log.info('Neither BOSH nor WebSocket connection methods have been specified with XEP-0156.');
    }
    return methods;
}
