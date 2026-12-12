import { html } from 'lit';
import { AsyncDirective } from 'lit/async-directive.js';
import { directive } from 'lit/directive.js';
import { u } from '@converse/headless';
import { getMediaEmbedURL, isSafeMediaHref } from 'utils/url.js';
import tplMediaLink from './media-link.js';

/**
 * Videos that failed to load. A message's text is rendered anew on every
 * change, so the directive itself can't remember this.
 * @type {Set<string>}
 */
const failed_urls = new Set();

class VideoDirective extends AsyncDirective {
    /**
     * @param {string} url
     * @param {boolean} [hide_url]
     */
    render(url, hide_url) {
        // Re-rendering the message mustn't bring back a video that failed.
        if (failed_urls.has(url)) return tplMediaLink(url);

        const { hostname } = u.getURL(url);
        return html`<figure>
            <video controls preload="metadata" src="${getMediaEmbedURL(url)}" @error=${() => this.onError(url)}></video>
            ${
                hide_url || !hostname || !isSafeMediaHref(url)
                    ? ''
                    : html`<a target="_blank" rel="noopener" title="${url}" href="${url}">${hostname}</a>`
            }
        </figure>`;
    }

    /**
     * @param {string} url
     */
    onError(url) {
        failed_urls.add(url);
        this.setValue(tplMediaLink(url));
    }
}

const renderVideo = directive(VideoDirective);

/**
 * Renders a video player, or a link to the video if it fails to load.
 * @param {string} url
 * @param {boolean} [hide_url]
 */
export default (url, hide_url) => html`${renderVideo(url, hide_url)}`;
