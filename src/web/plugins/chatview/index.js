/**
 * @copyright 2022, the Converse.js contributors
 * @license Mozilla Public License (MPLv2)
 */
import 'shared/chat/chat-content.js';
import 'shared/chat/help-messages.js';
import 'shared/chat/toolbar.js';
import ChatView from './chat.js';
import { _converse, api, converse, schemas } from '@converse/headless';
import { html } from 'lit';
import { getAttachmentMenuItems } from './attachments.js';
import tplComposerPanel from 'shared/chat/templates/composer-panel.js';
import 'shared/chat/reply-preview.js';

import './styles/index.scss';

const { Strophe } = converse.env;

// The reply preview's slot among the composer panels, smallest at the top.
const REPLY_PREVIEW_ORDER = 300;

converse.plugins.add('converse-chatview', {
    /* Plugin dependencies are other plugins which might be
     * overridden or relied upon, and therefore need to be loaded before
     * this plugin.
     *
     * If the setting "strict_plugin_dependencies" is set to true,
     * an error will be raised if the plugin is not found. By default it's
     * false, which means these plugins are only loaded opportunistically.
     */
    dependencies: ['converse-dragresize', 'converse-app-chat', 'converse-chat', 'converse-disco', 'converse-modal'],

    initialize() {
        /* The initialize function gets called as soon as the plugin is
         * loaded by converse.js's plugin machinery.
         */
        api.settings.extend(
            {
                'fetch_url_headers': false,
                'allowed_audio_domains': null,
                'allowed_image_domains': null,
                'allowed_video_domains': null,
                'auto_focus': true,
                'confirm_external_links': true,
                'debounced_content_rendering': true,
                'filter_url_query_params': null,
                'image_urls_regex': null,
                'message_limit': 0,
                'muc_hats': ['xep317'],
                'render_media': true,
                'show_message_avatar': true,
                'show_retraction_warning': true,
                'show_send_button': true,
                'show_toolbar': true,
                'use_system_emojis': true,
                'visible_toolbar_buttons': {
                    'clear': true,
                    'emoji': true,
                    'fileupload': true,
                    'location': false,
                    'spoiler': false,
                },
            },
            {
                deep_merge: ['visible_toolbar_buttons'],
                schemas: {
                    'render_media': schemas.anyOf([schemas.boolean, schemas.listOf(schemas.string)]),
                },
            },
        );

        const exports = {
            ChatBoxView: ChatView,
            ChatView,
        };
        Object.assign(_converse, exports); // DEPRECATED
        Object.assign(_converse.exports, exports);
        Object.assign(_converse.exports, { tplComposerPanel });

        api.listen.on('connected', () => api.disco.own.features.add(Strophe.NS.SPOILER));
        api.listen.on('getAttachmentMenuItems', getAttachmentMenuItems);

        api.listen.on('getComposerPanels', (container, panels) => {
            panels.push({
                name: 'reply-preview',
                order: REPLY_PREVIEW_ORDER,
                template: html`<converse-reply-preview .model=${container.model}></converse-reply-preview>`,
            });
            return panels;
        });
    },
});
