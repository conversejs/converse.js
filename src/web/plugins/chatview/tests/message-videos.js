import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { sizzle, u } = converse.env;

describe('A chat message containing video URLs', function () {
    it(
        'will render video streams using the video player',
        mock.initConverse(converse, ['chatBoxesFetched'], { fetch_url_headers: true }, async function (_converse) {
            const message = 'http://foo.bar/stream';
            const original_fetch = window.fetch.bind(window);
            spyOn(window, 'fetch').and.callFake(async (url, options) => {
                if (String(url) !== message) return original_fetch(url, options);
                return new Response('', {
                    status: 200,
                    headers: { 'Content-Type': 'video/mp4' },
                });
            });

            await mock.waitForRoster(_converse, 'current', 1);
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            await mock.sendMessage(_converse, view, message);
            await u.waitUntil(() => view.querySelectorAll('.chat-content video').length, 1000);
            const msg = sizzle('.chat-content .chat-msg:last .chat-msg__text').pop();
            expect(msg.querySelector('video').getAttribute('src')).toEqual(message);
            expect(msg.querySelector('img.chat-image')).toBe(null);
        }),
    );

    it(
        'will render videos from their URLs',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current');
            // let message = "https://i.imgur.com/Py9ifJE.mp4";
            const base_url = 'https://conversejs.org';
            let message = base_url + '/logo/conversejs-filled.mp4';

            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            await mock.sendMessage(_converse, view, message);
            await u.waitUntil(() => view.querySelectorAll('.chat-content video').length, 1000);
            let msg = sizzle('.chat-content .chat-msg:last .chat-msg__text').pop();
            expect(msg.querySelector('video').src).toEqual(message);

            message += '?param1=val1&param2=val2';
            await mock.sendMessage(_converse, view, message);
            await u.waitUntil(() => view.querySelectorAll('.chat-content video').length === 2, 1000);
            msg = sizzle('.chat-content .chat-msg:last .chat-msg__text').pop();
            expect(msg.querySelector('video').src).toEqual(message);
        }),
    );

    it(
        'will not render videos if render_media is false',
        mock.initConverse(converse, ['chatBoxesFetched'], { 'render_media': false }, async function (_converse) {
            await mock.waitForRoster(_converse, 'current');
            // let message = "https://i.imgur.com/Py9ifJE.mp4";
            const base_url = 'https://conversejs.org';
            const message = base_url + '/logo/conversejs-filled.mp4';

            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            await mock.sendMessage(_converse, view, message);
            const sel = '.chat-content .chat-msg:last .chat-msg__text';
            await u.waitUntil(
                () =>
                    sizzle(sel)
                        .pop()
                        .innerHTML.replace(/<!-.*?->/g, '')
                        .trim() === message,
            );
            expect(true).toBe(true);
        }),
    );

    it(
        'will allow rendering of videos from approved URLs only',
        mock.initConverse(
            converse,
            ['chatBoxesFetched'],
            { 'allowed_video_domains': ['conversejs.org'] },
            async function (_converse) {
                await mock.waitForRoster(_converse, 'current');
                let message = 'https://i.imgur.com/Py9ifJE.mp4';
                const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
                await mock.openChatBoxFor(_converse, contact_jid);
                const view = _converse.chatboxviews.get(contact_jid);
                spyOn(view.model, 'sendMessage').and.callThrough();
                await mock.sendMessage(_converse, view, message);
                await u.waitUntil(() => view.querySelectorAll('.chat-content .chat-msg').length === 1);

                const base_url = 'https://conversejs.org';
                message = base_url + '/logo/conversejs-filled.mp4';
                await mock.sendMessage(_converse, view, message);
                await u.waitUntil(() => view.querySelectorAll('.chat-content video').length, 1000);
                const msg = sizzle('.chat-content .chat-msg:last .chat-msg__text').pop();
                expect(msg.querySelector('video').src).toEqual(message);
            },
        ),
    );

    it(
        'will allow the user to toggle visibility of rendered videos',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current');
            // let message = "https://i.imgur.com/Py9ifJE.mp4";
            const base_url = 'https://conversejs.org';
            const message = base_url + '/logo/conversejs-filled.mp4';

            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            await mock.sendMessage(_converse, view, message);
            const sel = '.chat-content .chat-msg:last .chat-msg__text';
            await u.waitUntil(
                () =>
                    sizzle(sel)
                        .pop()
                        .innerHTML.replace(/<!-.*?->/g, '')
                        .trim() === message,
            );

            const actions_el = view.querySelector('converse-message-actions');
            await u.waitUntil(() => actions_el.textContent.includes('Hide media'));
            await u.waitUntil(() => view.querySelector('converse-chat-message-body video'));

            actions_el.querySelector('.chat-msg__action-hide-previews').click();
            await u.waitUntil(() => actions_el.textContent.includes('Show media'));
            await u.waitUntil(() => !view.querySelector('converse-chat-message-body video'));

            expect(
                view
                    .querySelector('converse-chat-message-body')
                    .innerHTML.replace(/<!-.*?->/g, '')
                    .trim(),
            ).toBe(`<a target="_blank" rel="noopener" href="${message}">${message}</a>`);
        }),
    );

    it(
        'will show a link instead of a video that fails to load',
        mock.initConverse(converse, ['chatBoxesFetched'], {}, async function (_converse) {
            await mock.waitForRoster(_converse, 'current', 1);
            const message = `${window.location.origin}/no-such-video.mp4`;
            const contact_jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
            await mock.openChatBoxFor(_converse, contact_jid);
            const view = _converse.chatboxviews.get(contact_jid);
            await mock.sendMessage(_converse, view, message);
            const msg = await u.waitUntil(() => sizzle('.chat-content .chat-msg:last .chat-msg__text').pop());
            await u.waitUntil(() => !msg.querySelector('video') && msg.querySelector('a'));
            expect(msg.querySelector('a').getAttribute('href')).toBe(message);

            // Rendering the message again keeps the link
            msg.requestUpdate();
            await msg.updateComplete;
            await u.waitUntil(() => msg.querySelector('a'));
            expect(msg.querySelector('video')).toBe(null);
        }),
    );
});
