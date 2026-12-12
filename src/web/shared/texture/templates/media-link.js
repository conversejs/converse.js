import { html } from 'lit';
import { getHyperlinkTemplate } from 'utils/html.js';
import { isSafeMediaHref } from 'utils/url.js';

/**
 * A link to media that couldn't be played. An opaque URL, such as the `blob:`
 * URL of decrypted OMEMO media, isn't one `getHyperlinkTemplate` links.
 * @param {string} url
 */
export default (url) =>
    isSafeMediaHref(url) && !/^https?:/i.test(url)
        ? html`<a target="_blank" rel="noopener" href="${url}">${url}</a>`
        : getHyperlinkTemplate(url);
