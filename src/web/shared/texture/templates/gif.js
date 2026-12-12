import { html } from 'lit';
import { getMediaEmbedURL, isSafeMediaHref } from 'utils/url.js';
import 'shared/gif/component.js';

/**
 * @param {string} url
 * @param {boolean} hide_url
 */
export default (url, hide_url) =>
    html`<converse-gif autoplay noloop fallback="empty" src=${getMediaEmbedURL(url)}></converse-gif>${
            hide_url || !isSafeMediaHref(url) ? '' : html`<a target="_blank" rel="noopener" href="${url}">${url}</a>`
        }`;
