import DOMPurify from 'dompurify';
import { html } from 'lit';
import { until } from 'lit/directives/until.js';
import { unsafeHTML } from 'lit/directives/unsafe-html.js';
import { __ } from 'i18n';
import { api, u } from '@converse/headless';
import renderTexture from 'shared/texture/directives/texture.js';
import { renderImage } from 'shared/texture/directives/image.js';
import tplVideo from 'shared/texture/templates/video.js';
import tplAudio from 'shared/texture/templates/audio.js';
import { getMediaEmbedURL, isSafeMediaHref, shouldRenderMediaFromURL } from 'utils/url.js';
import { getExtraCategories, tplHashtag } from '../texture.js';
import { isJIDName, shortenJID } from '../utils.js';
import 'shared/components/time.js';

/**
 * Classify an Atom `<link rel="enclosure">` attachment by its MIME `type`,
 * falling back to the URL's file extension when the feed omits a type.
 * @param {{ href: string, type?: string }} enc
 * @returns {'image'|'video'|'audio'|'other'}
 */
function enclosureKind(enc) {
    const type = (enc.type || '').toLowerCase();
    if (!type && !isSafeMediaHref(enc.href)) return 'other';

    if (type.startsWith('image/') || (!type && u.isURLWithImageExtension(enc.href))) return 'image';
    if (type.startsWith('video/') || (!type && u.isVideoURL(enc.href))) return 'video';
    if (type.startsWith('audio/') || (!type && u.isAudioURL(enc.href))) return 'audio';
    return 'other';
}

/** @type {Record<string, 'image'|'video'|'audio'>} */
const MEDIA_ELEMENT_KINDS = { IMG: 'image', VIDEO: 'video', AUDIO: 'audio' };

/**
 * Replace a media element whose URL the settings don't allow by a link to it,
 * or remove it if the URL isn't a safe link.
 * @param {Element} el
 * @param {string} src
 */
function replaceWithLink(el, src) {
    if (!isSafeMediaHref(src)) {
        el.remove();
        return;
    }
    const link = document.createElement('a');
    link.href = src;
    link.target = '_blank';
    link.rel = 'noopener';
    link.textContent = el.getAttribute('alt') || el.getAttribute('title') || src;
    el.replaceWith(link);
}

/**
 * Load an embedded media element (or `<source>`) from its upgraded URL, and
 * remember the original one for {@link onRichTextMediaError}.
 * @param {Element} el
 * @param {string} src
 */
function embedMedia(el, src) {
    el.setAttribute('src', getMediaEmbedURL(src));
    el.setAttribute('data-original-src', src);
}

/**
 * Replace rich text media that fails to load by a link to its original URL.
 * Listens in the capture phase, since `error` doesn't bubble.
 * A video or audio element is replaced once its last `<source>` has failed.
 */
const onRichTextMediaError = {
    capture: true,
    /** @param {Event} ev */
    handleEvent(ev) {
        const el = /** @type {Element} */ (ev.target);
        const media = el.nodeName === 'SOURCE' ? el.parentElement : el;
        if (!media || !MEDIA_ELEMENT_KINDS[media.nodeName]) return;
        if (el.nodeName === 'SOURCE' && el.nextElementSibling?.nodeName === 'SOURCE') return;

        replaceWithLink(media, el.getAttribute('data-original-src') ?? el.getAttribute('src'));
    },
};

/**
 * Sanitize Atom (X)HTML and apply the media settings to what it would load.
 * DOMPurify drops everything that could load a URL other than `src`: inline
 * styles, `<style>`, `srcset`, `poster`, `background`, `<picture>` and
 * `<track>`, as well as SVG and MathML.
 * - A `<source>` is kept only inside a video or audio element that may load it.
 * - An image, video or audio element whose `src` the settings don't allow, or
 *   a video or audio element left without a source, is replaced by a link to
 *   its (first) URL, or removed if that isn't a safe link.
 * - Any other element loses its `src`.
 * - Media that may be loaded is embedded through {@link getMediaEmbedURL}.
 * @param {string} markup
 * @returns {string}
 */
function sanitizeRichText(markup) {
    const fragment = DOMPurify.sanitize(markup, {
        RETURN_DOM_FRAGMENT: true,
        USE_PROFILES: { html: true },
        FORBID_TAGS: ['style', 'picture', 'track'],
        FORBID_ATTR: ['style', 'background', 'srcset', 'poster', 'data-original-src'],
    });
    /** @type {Map<Element, string>} */
    const rejected_sources = new Map();
    for (const source of fragment.querySelectorAll('source')) {
        const parent = source.parentElement;
        const kind = parent && MEDIA_ELEMENT_KINDS[parent.nodeName];
        const src = source.getAttribute('src');
        if (kind && kind !== 'image' && src && shouldRenderMediaFromURL(src, kind)) {
            embedMedia(source, src);
            continue;
        }

        if (kind && src && !rejected_sources.has(parent)) rejected_sources.set(parent, src);
        source.remove();
    }
    for (const [media, src] of rejected_sources) {
        if (!media.hasAttribute('src') && !media.querySelector('source')) replaceWithLink(media, src);
    }
    for (const el of fragment.querySelectorAll('[src]:not(source)')) {
        const kind = MEDIA_ELEMENT_KINDS[el.nodeName];
        const src = el.getAttribute('src');
        if (!kind) {
            el.removeAttribute('src');
        } else if (shouldRenderMediaFromURL(src, kind)) {
            embedMedia(el, src);
        } else {
            replaceWithLink(el, src);
        }
    }
    const container = document.createElement('div');
    container.append(fragment);
    return container.innerHTML;
}

/**
 * A map URL for a geotag's coordinates, via the configurable `geouri_replacement`
 * (OpenStreetMap by default), reusing the same mapping the chat texture pipeline
 * applies to inline `geo:` URIs.
 * @param {{ lat: number, lon: number }} geoloc
 * @returns {string}
 */
function geolocMapUrl(geoloc) {
    return `geo:${geoloc.lat},${geoloc.lon}`.replace(
        /geo:([\-0-9.]+),([\-0-9.]+)/,
        api.settings.get('geouri_replacement'),
    );
}

/**
 * A human-readable label for a geotag: its place name, else its coordinates.
 * @param {{ lat?: number, lon?: number, label?: string }} geoloc
 * @returns {string}
 */
function geolocLabel(geoloc) {
    return geoloc.label || (geoloc.lat !== undefined ? `${geoloc.lat}, ${geoloc.lon}` : '');
}

/**
 * @param {import('../message.js').default} el
 */
export default (el) => {
    const m = el.model;
    const time = m.get('time');
    const name = m.get('displayName');

    const author_jid = m.get('author_jid');
    const identity_jid = author_jid ?? m.getAuthorJID();
    const name_is_jid = isJIDName(name, identity_jid);
    const author = name_is_jid ? shortenJID(identity_jid) : name;
    const handle = name_is_jid ? '' : shortenJID(author_jid);

    // The community/topic feed this post came through (a news/topic node, not a
    // personal microblog), so the reader can open its feed. Null for own-author
    // posts, where naming the feed would just repeat the author.
    const source = m.getSourceFeed();
    const via_full = source ? __('via %1$s on %2$s', source.title, source.jid) : '';
    const via = source ? __('via %1$s on %2$s', source.title, shortenJID(source.jid)) : '';

    // For a repost the main author (avatar + name + handle) is the *original*
    // poster; this eyebrow names who repeated it into the feed, so the two are
    // never conflated (X.com-style "<reposter> reposted").
    const reposter = m.get('is_mine') ? __('You') : (m.getReposterName() ?? '');

    // Render one Atom text construct. Atom-native feeds (blogs, Movim) send
    // `type="html"`/`"xhtml"` markup, kept as the `_xhtml` variant: render it
    // sanitized so links and formatting survive rather than showing as literal
    // tags. Plain-text constructs go through the shared texture pipeline.
    const render_media = api.settings.get('render_media');
    const renderConstruct = (/** @type {string} */ text, /** @type {string} */ xhtml) =>
        xhtml
            ? html`<div class="social-post__richtext" @error=${onRichTextMediaError}>
                  ${unsafeHTML(sanitizeRichText(xhtml))}
              </div>`
            : renderTexture(text, 0, {
                  render_styling: true,
                  render_hashtags: true,
                  show_images: render_media,
                  embed_audio: render_media,
                  embed_videos: render_media,
                  onImgClick: /** @param {MouseEvent} ev */ (ev) => el.onImgClick(ev),
                  onImgLoad: () => el.onImgLoad(),
              });

    // Render a media attachment (<link rel="enclosure">)
    const renderEnclosure = (/** @type {{ href: string, type?: string, title?: string }} */ enc) => {
        const kind = enclosureKind(enc);
        if (kind !== 'other' && shouldRenderMediaFromURL(enc.href, kind)) {
            switch (kind) {
                case 'image':
                    // Pass the URL as the image's href so a failed load (e.g. an
                    // expired CDN link) degrades to a hyperlink via the directive's
                    // onError.
                    return renderImage(
                        enc.href,
                        enc.href,
                        () => el.onImgLoad(),
                        (ev) => el.onImgClick(ev),
                    );
                case 'video':
                    return tplVideo(enc.href, true);
                case 'audio':
                    return tplAudio(enc.href, true, enc.title);
            }
        }
        if (!isSafeMediaHref(enc.href)) {
            return html`<span class="social-post__enclosure-link">${enc.title || enc.href}</span>`;
        }
        return html`<a class="social-post__enclosure-link" href="${enc.href}" target="_blank" rel="noopener"
            >${enc.title || enc.href}</a
        >`;
    };
    const enclosures = m.get('enclosures') ?? [];

    // Structured tags (Atom <category>) not already shown as inline #hashtags in
    // the body, rendered as a clickable tag footer.
    const extra_categories = getExtraCategories(m);

    // XEP-0080 geotag (XEP-0277 § Geotagging): a location line linking to a map.
    const geoloc = m.get('geoloc');

    // An Atom entry can carry up to three text constructs:
    // <title>, <summary> and <content>
    //
    // A lone construct renders as plain text; a <title> sitting above other constructs
    // becomes a bold heading; a <summary> shown above <content> is italicised,
    // with <content> in normal weight below it.
    const title = m.get('title');
    const summary = m.get('summary');
    const content = m.get('content');
    const title_xhtml = m.get('title_xhtml');
    const summary_xhtml = m.get('summary_xhtml');
    const content_xhtml = m.get('content_xhtml');
    const title_is_heading = !!(title || title_xhtml) && !!(summary || summary_xhtml || content || content_xhtml);

    // The entry's canonical URL (<link rel="alternate">). Surface it as a "Read
    // more" link so news/blog posts whose body is only a teaser stay reachable.
    // Suppress it when the rendered body already links to the same URL (WordPress
    // bridges embed their own "read more" anchor in <content>), to avoid doubling.
    const alternate_url = m.get('alternate_url');
    const body_links_to_source =
        !!alternate_url &&
        [content_xhtml, content, summary_xhtml, summary, title_xhtml].some((s) => s?.includes(alternate_url));

    // Colour the author name per-author
    const color = m.get('color');
    const author_style = color
        ? `color: ${color}`
        : until(
              m.getColor().then((c) => `color: ${c}`),
              '',
          );

    const avatar = html`<converse-avatar
        .model=${m}
        class="avatar"
        name="${name}"
        nonce=${m.vcard?.get('vcard_updated')}
        height="40"
        width="40"
    ></converse-avatar>`;

    return html`
        <article class="social-post ${m.get('is_mine') ? 'social-post--mine' : ''}">
            ${
                m.get('is_repost')
                    ? html`<div class="social-post__repost">
                          <converse-icon size="0.8em" class="fa fa-retweet"></converse-icon>
                          <span>${__('%1$s reposted', reposter)}</span>
                      </div>`
                    : ''
            }
            <div class="social-post__row">
                <a
                    class="show-msg-author-modal social-post__avatar"
                    @click=${(ev) => el.showProfile(ev)}
                    title="${__('View profile')}"
                    >${avatar}</a
                >
                <div class="social-post__main">
                    <header class="social-post__header">
                        <a
                            class="show-msg-author-modal social-post__author"
                            style="${author_style}"
                            title="${name_is_jid ? identity_jid : __('View profile')}"
                            @click=${(ev) => el.showProfile(ev)}
                            >${author}</a
                        >
                        ${handle ? html`<span class="social-post__jid" title="${author_jid}">${handle}</span>` : ''}
                        ${
                            time
                                ? html`<converse-time timestamp="${time}" class="social-post__time"></converse-time>`
                                : ''
                        }
                        ${
                            el._editing
                                ? ''
                                : el.threaditem
                                  ? html`
                                        <button
                                            type="button"
                                            class="social-post__action social-post__action--comment"
                                            title="${__('Reply')}"
                                            aria-label="${__('Reply')}"
                                            @click=${() => el.onDrillIn()}
                                        >
                                            <converse-icon size="1em" class="fa fa-comments"></converse-icon>
                                            ${
                                                m.get('reply_count')
                                                    ? html`<span class="social-post__count"
                                                          >${m.get('reply_count')}</span
                                                      >`
                                                    : ''
                                            }
                                        </button>
                                        <button
                                            type="button"
                                            class="social-post__action social-post__action--like ${
                                                m.get('liked_by_me') ? 'social-post__action--liked' : ''
                                            }"
                                            title="${m.get('liked_by_me') ? __('Unlike') : __('Like')}"
                                            aria-label="${m.get('liked_by_me') ? __('Unlike') : __('Like')}"
                                            aria-pressed="${m.get('liked_by_me') ? 'true' : 'false'}"
                                            ?disabled=${el._liking}
                                            @click=${() => el.onToggleLike()}
                                        >
                                            <converse-icon size="1em" class="fa fa-heart"></converse-icon>
                                            ${
                                                m.get('like_count')
                                                    ? html`<span class="social-post__count"
                                                          >${m.get('like_count')}</span
                                                      >`
                                                    : ''
                                            }
                                        </button>
                                    `
                                  : el.compact
                                    ? ''
                                    : html`
                                          <button
                                              type="button"
                                              class="social-post__action social-post__action--comment"
                                              title="${__('Comments')}"
                                              aria-label="${__('Comments')}"
                                              @click=${() => el.onComments()}
                                          >
                                              <converse-icon size="1em" class="fa fa-comments"></converse-icon>
                                              ${
                                                  m.get('comment_count')
                                                      ? html`<span class="social-post__count"
                                                            >${m.get('comment_count')}</span
                                                        >`
                                                      : ''
                                              }
                                          </button>
                                          <button
                                              type="button"
                                              class="social-post__action social-post__action--like ${
                                                  m.get('liked_by_me') ? 'social-post__action--liked' : ''
                                              }"
                                              title="${m.get('liked_by_me') ? __('Unlike') : __('Like')}"
                                              aria-label="${m.get('liked_by_me') ? __('Unlike') : __('Like')}"
                                              aria-pressed="${m.get('liked_by_me') ? 'true' : 'false'}"
                                              ?disabled=${el._liking}
                                              @click=${() => el.onToggleLike()}
                                          >
                                              <converse-icon size="1em" class="fa fa-heart"></converse-icon>
                                              ${
                                                  m.get('like_count')
                                                      ? html`<span class="social-post__count"
                                                            >${m.get('like_count')}</span
                                                        >`
                                                      : ''
                                              }
                                          </button>
                                          ${
                                              m.get('is_mine')
                                                  ? html`${
                                                            m.get('is_repost')
                                                                ? ''
                                                                : html`<button
                                                                      type="button"
                                                                      class="social-post__action social-post__action--edit"
                                                                      title="${__('Edit')}"
                                                                      aria-label="${__('Edit')}"
                                                                      @click=${() => el.onEdit()}
                                                                  >
                                                                      <converse-icon
                                                                          size="1em"
                                                                          class="fa fa-pen"
                                                                      ></converse-icon>
                                                                  </button>`
                                                        }
                                                        <button
                                                            type="button"
                                                            class="social-post__action social-post__action--delete"
                                                            title="${__('Delete')}"
                                                            aria-label="${__('Delete')}"
                                                            @click=${() => el.onRetract()}
                                                        >
                                                            <converse-icon
                                                                size="1em"
                                                                class="fa fa-trash-alt"
                                                            ></converse-icon>
                                                        </button>`
                                                  : html`<button
                                                        type="button"
                                                        class="social-post__action social-post__action--repost"
                                                        title="${__('Repost')}"
                                                        aria-label="${__('Repost')}"
                                                        ?disabled=${el._reposting}
                                                        @click=${() => el.onRepost()}
                                                    >
                                                        <converse-icon size="1em" class="fa fa-retweet"></converse-icon>
                                                    </button>`
                                          }
                                      `
                        }
                    </header>
                    ${
                        source && !el.hidesource
                            ? html`<a
                                  class="social-post__via"
                                  @click=${(/** @type {MouseEvent} */ ev) => el.showSourceFeed(ev)}
                                  title="${via === via_full ? __('View this feed') : via_full}"
                                  >${via}</a
                              >`
                            : ''
                    }
                    ${
                        el._editing
                            ? html`<converse-social-compose-rich
                                  class="social-post__edit"
                                  .model=${m.collection?.feed}
                                  .post=${m}
                                  @edited=${() => el.onEditDone()}
                                  @canceledit=${() => el.onEditDone()}
                              ></converse-social-compose-rich>`
                            : html`
                                  <div
                                      class="social-post__body"
                                      @click=${(/** @type {MouseEvent} */ ev) => el.onBodyClicked(ev)}
                                  >
                                      ${
                                          title || title_xhtml
                                              ? html`<div
                                                    class="social-post__title ${title_is_heading ? 'social-post__title--heading' : ''}"
                                                >
                                                    ${renderConstruct(title, title_xhtml)}
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          summary || summary_xhtml
                                              ? html`<div
                                                    class="social-post__summary ${content ? 'social-post__summary--excerpt' : ''}"
                                                >
                                                    ${renderConstruct(summary, summary_xhtml)}
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          content || content_xhtml
                                              ? html`<div class="social-post__content">
                                                    ${renderConstruct(content, content_xhtml)}
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          enclosures.length
                                              ? html`<div class="social-post__media">
                                                    ${enclosures.map(
                                                        (enc) =>
                                                            html`<div class="social-post__enclosure">
                                                                ${renderEnclosure(enc)}
                                                            </div>`,
                                                    )}
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          extra_categories.length
                                              ? html`<div class="social-post__tags">
                                                    ${extra_categories.map((tag) => tplHashtag(tag))}
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          geoloc
                                              ? html`<div class="social-post__location">
                                                    <converse-icon size="0.9em" class="fa fa-globe"></converse-icon>
                                                    ${
                                                        geoloc.lat !== undefined
                                                            ? html`<a
                                                                  href="${geolocMapUrl(geoloc)}"
                                                                  target="_blank"
                                                                  rel="noopener noreferrer"
                                                                  >${geolocLabel(geoloc)}</a
                                                              >`
                                                            : html`<span>${geolocLabel(geoloc)}</span>`
                                                    }
                                                </div>`
                                              : ''
                                      }
                                      ${
                                          alternate_url && !body_links_to_source
                                              ? html`<div class="social-post__source">
                                                    <a
                                                        href="${alternate_url}"
                                                        target="_blank"
                                                        rel="noopener noreferrer"
                                                    >
                                                        <converse-icon
                                                            size="0.9em"
                                                            class="fa fa-external-link-alt"
                                                        ></converse-icon>
                                                        <span>${__('Read more')}</span>
                                                    </a>
                                                </div>`
                                              : ''
                                      }
                                  </div>
                              `
                    }
                </div>
            </div>
        </article>
    `;
};
