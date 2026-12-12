import { api, log, u } from '@converse/headless';

/**
 * @param {string[]} whitelist
 * @param {string|URL} url
 */
export function isDomainWhitelisted(whitelist, url) {
    const uri = u.getURL(url);
    const parts = uri.hostname.split('.');
    const domain = parts.slice(-2).join('.'); // Get the last two parts for domain and TLD
    const subdomain = parts.slice(0, -2).join('.'); // Get everything before the last two parts
    const fulldomain = `${subdomain ? `${subdomain}.` : ''}${domain}`;
    return whitelist.includes(domain) || whitelist.includes(fulldomain);
}

/**
 * @param {string|URL} url
 * @param {string} setting
 */
export function isDomainAllowed(url, setting) {
    const allowed_domains = api.settings.get(setting);
    if (!Array.isArray(allowed_domains)) {
        return true;
    }
    try {
        return isDomainWhitelisted(allowed_domains, url);
    } catch (error) {
        log.debug(error);
        return false;
    }
}

/**
 * Accepts a {@link MediaURLData} object and then checks whether its domain is
 * allowed for rendering in the chat.
 * @param {{ url: string, is_audio?: boolean, is_image?: boolean, is_video?: boolean }} o
 * @returns {boolean}
 */
export function isMediaURLDomainAllowed(o) {
    return (
        (o.is_audio && isDomainAllowed(o.url, 'allowed_audio_domains')) ||
        (o.is_video && isDomainAllowed(o.url, 'allowed_video_domains')) ||
        (o.is_image && isDomainAllowed(o.url, 'allowed_image_domains'))
    );
}

/**
 * Given a url, check whether the protocol being used is allowed for rendering
 * the media in the chat (as opposed to just rendering a URL hyperlink).
 * A URL that can't be parsed (such as a relative one) is not allowed.
 * On an https page an `http:` URL is allowed, since it's embedded from
 * {@link getMediaEmbedURL}, which upgrades it to https.
 * @param {string} url
 * @param {string} [page_protocol] - The page's protocol, for tests.
 * @returns {boolean}
 */
export function isAllowedProtocolForMedia(url, page_protocol = window.location.protocol) {
    let uri;
    try {
        uri = u.getURL(url);
    } catch {
        return false;
    }
    if (['chrome-extension:', 'file:', 'http:'].includes(page_protocol)) {
        return true;
    }
    return page_protocol === 'https:' && ['https:', 'http:', 'aesgcm:'].includes(uri.protocol.toLowerCase());
}

/**
 * The URL to load embedded media from. On an https page, an `http:` URL is
 * upgraded to https: browsers would upgrade the request or block it anyway,
 * and `fetch()` (used for GIFs and WebP) is blocked outright. Links to the
 * media keep the original URL.
 * @param {string} url
 * @param {string} [page_protocol] - The page's protocol, for tests.
 * @returns {string}
 */
export function getMediaEmbedURL(url, page_protocol = window.location.protocol) {
    if (page_protocol !== 'https:' || !/^http:/i.test(url)) return url;

    return url.replace(/^http:/i, 'https:');
}

/**
 * @param {string} url_text
 * @param {"audio"|"image"|"video"} type
 * @param {boolean} [override] - `false` never renders the media. `true`
 *  ignores the `render_media` setting (as when the user asks to show the
 *  media), but the `allowed_*_domains` settings and the URL scheme still apply.
 */
export function shouldRenderMediaFromURL(url_text, type, override) {
    if (override === false || !isAllowedProtocolForMedia(url_text)) {
        return false;
    }
    if (!isDomainAllowed(url_text, `allowed_${type}_domains`)) {
        return false;
    }
    if (override === true) {
        return true;
    }
    const may_render = api.settings.get('render_media');
    return Array.isArray(may_render) ? isDomainWhitelisted(may_render, url_text) : !!may_render;
}

/**
 * Whether a media URL may be used as a link's `href`.
 * @param {string} url
 * @returns {boolean}
 */
export function isSafeMediaHref(url) {
    try {
        return ['http:', 'https:', 'blob:'].includes(u.getURL(url).protocol);
    } catch {
        return false;
    }
}

/**
 * Takes the `filter_url_query_params` array from the settings and
 * removes any query strings from the URL that matches those values.
 * @param {string} url
 * @return {string}
 */
export function filterQueryParamsFromURL(url) {
    const setting = api.settings.get('filter_url_query_params');
    if (!setting) return url;

    const to_remove = Array.isArray(setting) ? setting : [setting];
    const url_obj = u.getURL(url);
    to_remove.forEach(/** @param {string} p */ (p) => url_obj.searchParams.delete(p));

    return url_obj.toString();
}
