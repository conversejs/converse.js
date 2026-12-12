import { html } from 'lit';
import { getMediaEmbedURL } from 'utils/url.js';

export default /** @param {Record<string, string>} o */ (o) =>
    html`<img class="chat-image chat-image--modal" src="${getMediaEmbedURL(o.src)}" />`;
