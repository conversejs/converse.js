import { _converse, api, u } from '@converse/headless';
import { CustomElement } from 'shared/components/element.js';
import { MOBILE_CUTOFF } from 'shared/constants.js';
import DragResizable from 'plugins/dragresize/mixin.js';
import tplControlbox from './templates/controlbox.js';
import './navbar.js';

/**
 * The ControlBox is the section of the chat that contains the open groupchats,
 * bookmarks and roster.
 *
 * In `overlayed` `view_mode` it's a box like the chat boxes, in `fullscreen`
 * `view_mode` it's a left-aligned sidebar.
 */
class ControlBoxView extends DragResizable(CustomElement) {
    initialize() {
        this.setModel();
        const { chatboxviews } = _converse.state;
        chatboxviews.add('controlbox', this);
        if (this.model.get('connected') && this.model.get('closed') === undefined) {
            this.model.set('closed', !api.settings.get('show_controlbox_by_default'));
        }
        this.viewportMediaQuery = window.matchMedia(`(max-width: ${MOBILE_CUTOFF}px)`);
        this.renderOnViewportChange = () => this.requestUpdate();
        /**
         * Triggered when the _converse.ControlBoxView has been initialized and therefore
         * exists. The controlbox contains the login and register forms when the user is
         * logged out and a list of the user's contacts and group chats when logged in.
         * @event _converse#controlBoxInitialized
         * @type {ControlBoxView}
         * @example _converse.api.listen.on('controlBoxInitialized', view => { ... });
         */
        api.trigger('controlBoxInitialized', this);
    }

    connectedCallback() {
        super.connectedCallback();
        this.sidebarObserver = new ResizeObserver(() => this.updateSidebarValue());
        this.sidebarObserver.observe(this);
        this.viewportMediaQuery.addEventListener('change', this.renderOnViewportChange);
    }

    /** @param {import('lit').PropertyValues} changed */
    updated(changed) {
        super.updated(changed);
        this.applySidebarWidth();
        this.updateSidebarValue();
    }

    applySidebarWidth() {
        const app = this.parentElement;
        if (!app?.matches('converse-app-chat')) return;
        const width = this.model?.get('sidebar_width');
        app.classList.toggle('sidebar-resized', Boolean(width));
        if (width) {
            app.style.setProperty('--sidebar-size', width + '%');
        } else {
            app.style.removeProperty('--sidebar-size');
        }
    }

    updateSidebarValue() {
        const handle = this.querySelector('.sidebar-resizer');
        if (handle && this.parentElement?.clientWidth) {
            handle.setAttribute(
                'aria-valuenow',
                String(Math.round((100 * this.clientWidth) / this.parentElement.clientWidth)),
            );
        }
    }

    disconnectedCallback() {
        super.disconnectedCallback();
        _converse.state.chatboxviews.remove('controlbox', this);
        this.sidebarObserver.disconnect();
        this.viewportMediaQuery.removeEventListener('change', this.renderOnViewportChange);
    }

    setModel() {
        this.model = _converse.state.chatboxes.get('controlbox');
        this.listenTo(_converse.state.connfeedback, 'change:connection_status', () => this.requestUpdate());
        api.waitUntil('initialized').then(() => this.requestUpdate());
        this.listenTo(this.model, 'change:session_end_reason', () => this.requestUpdate());
        this.listenTo(this.model, 'change:sidebar_width', () => this.applySidebarWidth());
        this.listenTo(this.model, 'change:active-form', () => this.requestUpdate());
        this.listenTo(this.model, 'change:connected', () => this.requestUpdate());
        this.requestUpdate();
    }

    render() {
        if (api.settings.get('view_mode') === 'overlayed') {
            return this.model && !this.model.get('closed') ? tplControlbox(this) : '';
        }
        return tplControlbox(this);
    }

    close(ev) {
        ev?.preventDefault?.();
        if (api.settings.get('sticky_controlbox') || api.settings.get('view_mode') !== 'overlayed') {
            return;
        }
        u.safeSave(this.model, { closed: true });
        api.trigger('controlBoxClosed', this);
        return this;
    }
}

api.elements.define('converse-controlbox', ControlBoxView);

export default ControlBoxView;
