import { html } from 'lit';
import { u } from '@converse/headless';
import { isDomainAllowed, isSafeMediaHref } from 'utils/url.js';
import 'shared/texture/components/image.js';

/**
 * @param {string} image
 * @returns {boolean}
 */
function isValidImage(image) {
    return image && isDomainAllowed(image, 'allowed_image_domains') && u.isValidURL(image);
}

/**
 * The unfurl's URL, normalised (so that `www.` gets a scheme), or `null` if
 * it may not be used as a link.
 * @param {import('../unfurl').default} el
 * @returns {URL|null}
 */
function getLinkURL(el) {
    const url = el.url || '';
    return url && isSafeMediaHref(url) ? u.getURL(url) : null;
}

/**
 * @param {import('../unfurl').default} el
 * @param {(title: string) => import('lit').TemplateResult} wrapped_template
 */
function tplUrlWrapper(el, wrapped_template) {
    const image = el.image || '';
    const title = el.title || '';
    const link = getLinkURL(el);
    return link && !u.isGIFURL(image)
        ? html`<a href="${link.href}" target="_blank" rel="noopener">${wrapped_template(title)}</a>`
        : wrapped_template(title ?? '');
}

/**
 * @param {import('../unfurl').default} el
 */
function tplImage(el) {
    const image = el.image || '';
    return html`<converse-image
        class="card-img-top hor_centered"
        href="${getLinkURL(el)?.href ?? ''}"
        src="${image}"
        .onImgLoad=${() => el.onImageLoad()}
    ></converse-image>`;
}
/**
 * @param {import('../unfurl').default} el
 */
export default (el) => {
    const description = el.description || '';
    const image = el.image || '';
    const title = el.title || '';
    const url = el.url || '';
    const link = getLinkURL(el);
    const show_image = isValidImage(image);
    const has_body_info = title || description || url;

    if (show_image || has_body_info) {
        return html`<div class="card card--unfurl">
            ${show_image ? tplImage(el) : ''}
            ${
                has_body_info
                    ? html` <div class="card-body">
                          ${
                              title
                                  ? tplUrlWrapper(
                                        el,
                                        /** @param {string} title */ (title) =>
                                            html`<h5 class="card-title">${title}</h5>`,
                                    )
                                  : ''
                          }
                          ${
                              description
                                  ? html`<p class="card-text">
                                        <converse-texture text=${description}></converse-texture>
                                    </p>`
                                  : ''
                          }
                          ${
                              link
                                  ? html`<p class="card-text">
                                        <a href="${link.href}" target="_blank" rel="noopener">${link.hostname}</a>
                                    </p>`
                                  : ''
                          }
                      </div>`
                    : ''
            }
        </div>`;
    } else {
        return '';
    }
};
