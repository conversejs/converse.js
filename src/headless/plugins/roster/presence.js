import Resources from './resources.js';
import { Model } from '@converse/skeletor';

/**
 * @extends {Model<import('./types').PresenceModelAttrs>}
 */
class Presence extends Model {
    get idAttribute() {
        return 'jid';
    }

    defaults() {
        return {
            presence: /** @type {import('./types').PresenceTypes | 'offline'} */ ('offline'),
        };
    }

    initialize() {
        super.initialize();
        this.resources = new Resources(null, { jid: this.get('jid') });

        this.listenTo(this.resources, 'update', this.onResourcesChanged);
        this.listenTo(this.resources, 'change', this.onResourcesChanged);
    }

    onResourcesChanged() {
        const hpr = this.getHighestPriorityResource();
        const { presence, show } = hpr?.attributes ?? {};
        const is_bot = this.resources.models.some((r) => r.get('is_bot'));
        this.save({ presence, show, is_bot });
    }

    getStatus() {
        const presence = this.get('presence');
        if (presence === 'offline') {
            return 'offline';
        }
        return this.get('show') || presence || 'offline';
    }

    /**
     * Return the resource with the highest priority.
     * If multiple resources have the same priority, take the latest one.
     */
    getHighestPriorityResource() {
        return this.resources.sortBy((r) => `${r.get('priority')}-${r.get('timestamp')}`).reverse()[0];
    }

    /**
     * Adds a new resource and it's associated attributes as taken
     * from the passed in presence stanza.
     * Also updates the presence if the resource has higher priority (and is newer).
     * @param {import('./types').PresenceAttributes} attrs
     */
    addResource(attrs) {
        const settings = {
            ...attrs,
            name: attrs.resource,
            presence: attrs.type === 'unavailable' ? 'offline' : 'online',
        };
        const resource = this.resources.get(settings.name);
        if (resource) {
            resource.save(settings);
        } else {
            this.resources.create(settings);
        }
    }

    /**
     * Remove the passed in resource from the resources map.
     * Also redetermines the presence given that there's one less
     * resource.
     * @param {import('./types').PresenceAttributes} attrs
     */
    removeResource({ resource: name }) {
        const resource = this.resources.get(name);
        if (resource) {
            resource.destroy();
        } else {
            // A cached status can outlive the resources that backed it, for
            // example when their store was lost, so recompute it.
            this.onResourcesChanged();
        }
    }

    /**
     * Sets this presence offline and forgets its resources.
     * @returns {Promise<void>} Settles once saved. A save that's still under
     *  way would overwrite a presence that follows.
     */
    async reset() {
        await this.resources.clearStore();
        await this.save({ presence: 'offline', show: undefined, is_bot: false }, { promise: true });
    }
}

export default Presence;
