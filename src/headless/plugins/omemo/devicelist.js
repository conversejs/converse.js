import log from '@converse/log';
import { getOpenPromise } from '@converse/openpromise';
import * as errors from '../../shared/errors.js';
import { parsers } from '../../shared/index.js';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import { UNDECIDED, UNTRUSTED } from './constants.js';
import { OMEMOVersionAwareModel } from './version-aware-model.js';

const { Strophe, stx, sizzle, u } = converse.env;

/**
 * @extends {OMEMOVersionAwareModel<import('../../shared/types').JIDModelAttributes>}
 */
class DeviceList extends OMEMOVersionAwareModel {
    /**
     * Whether the most recent server fetch for this device list failed
     * (timeout/error) rather than authoritatively returning no devices.
     * @type {boolean}
     */
    #last_fetch_failed = false;

    get idAttribute() {
        return 'jid';
    }

    initialize() {
        super.initialize();
        this.initialized = this.initDevices();
    }

    initDevices() {
        this.devices = new _converse.exports.Devices(null, { version: this.getVersion() });
        const bare_jid = _converse.session.get('bare_jid');
        const version_suffix = this.isV2() ? '-omemo2' : '';
        const id = `converse.devicelist-${bare_jid}-${this.get('jid')}${version_suffix}`;
        u.initStorage(this.devices, id);
        /**
         * Resolves once the devices we know of have been read from storage, with
         * whether that succeeded. Unlike `initialized`, it doesn't wait for the server.
         */
        this.loaded = getOpenPromise();
        return this.fetchDevices();
    }

    /**
     * This JID's device list for the other OMEMO version, if there is one.
     * @returns {DeviceList|undefined}
     */
    get other_list() {
        const { devicelists, devicelists_v2 } = _converse.state;
        return (this.isV2() ? devicelists : devicelists_v2)?.get(this.get('jid'));
    }

    /**
     * Logs it if we couldn't read which devices are distrusted for the other OMEMO version.
     * @param {boolean|undefined} loaded - What the other list's `loaded` resolved to
     */
    #checkOtherList(loaded) {
        if (loaded === false) {
            log.error(`Could not read which devices of ${this.get('jid')} are distrusted`);
        }
    }

    /**
     * Returns the device with the given id, which is added if it's not in the list yet.
     *
     * A device that supports both OMEMO versions is in two lists. If the user
     * distrusts its entry in the other list, the new one starts out distrusted too.
     * Otherwise a distrusted device would get messages again by adding a version.
     * "Trusted" isn't taken over, since each version has its own identity key,
     * and the user hasn't seen the new one.
     * @param {string} id
     * @returns {Promise<import('./device').default>}
     */
    async ensureDevice(id) {
        this.#checkOtherList(await this.other_list?.loaded);
        return this.#ensureDevice(id);
    }

    /**
     * Does what {@link DeviceList#ensureDevice} says, at once. The other list must have been loaded.
     * @param {string} id
     * @returns {import('./device').default|Promise<import('./device').default>} A promise if the
     *      device is new, for when it's stored. It's in the list already.
     */
    #ensureDevice(id) {
        const is_distrusted = this.other_list?.devices.get(id)?.get('trusted') === UNTRUSTED;
        const device = this.devices.get(id);
        if (device) {
            // An inactive device is being listed again, and may have been distrusted in the meantime.
            if (is_distrusted && !device.get('active') && device.get('trusted') === UNDECIDED) {
                device.save('trusted', UNTRUSTED);
            }
            return device;
        }
        const trusted = is_distrusted ? UNTRUSTED : UNDECIDED;
        return this.devices.create({ id, jid: this.get('jid'), trusted }, { promise: true });
    }

    /**
     * Takes over the ids that the server lists now: adds the new devices, and
     * makes those that are no longer listed inactive.
     * @param {string[]} device_ids
     */
    async updateDevices(device_ids) {
        this.#checkOtherList(await this.other_list?.loaded);

        // Nothing is waited for until every change is made, as another update
        // could otherwise come in between, and its changes be undone.
        const is_own = this.get('jid') === _converse.session.get('bare_jid');
        const own_id = _converse.state.omemo_store.get('device_id');
        this.devices
            .filter((d) => !device_ids.includes(d.get('id')))
            .filter((d) => !(is_own && d.get('id') === own_id)) // We don't make the current device inactive
            .forEach((d) => d.save('active', false));

        const stored = device_ids.map((id) => {
            const known = this.devices.get(id);
            // Before it's made active, as only an inactive device can become distrusted here.
            const device = this.#ensureDevice(id);
            known?.save('active', true);
            return device;
        });
        for (const result of await Promise.allSettled(stored)) {
            if (result.status === 'rejected') log.error(result.reason);
        }
    }

    /**
     * @param {import('./devices').default} collection
     */
    /**
     * Whether the most recent server fetch for this device list failed
     * (timeout or error stanza), as opposed to authoritatively returning no
     * devices (an empty list or item-not-found). Callers use this to decide
     * whether an empty device list is worth re-fetching: a genuine "no devices"
     * answer is not (a PEP push will inform us if that changes, since we
     * advertise `+notify`), but a transient failure is.
     * @returns {boolean}
     */
    get lastFetchFailed() {
        return this.#last_fetch_failed;
    }

    async onDevicesFound(collection) {
        // After a failed fetch, the only device here may be our own new one.
        if (collection.length === 0 || this.#last_fetch_failed || this.get('is_unlisted')) {
            let ids = [];
            try {
                ids = await this.fetchDevicesFromServer();
                this.#last_fetch_failed = false;
            } catch (e) {
                // We deliberately leave this (empty) device list in place
                // instead of destroying it. `onDevicesFound` runs from within
                // `initialize`, so destroying here would orphan the model
                // mid-initialization (removing it from the collection and
                // storage while `this.initialized` is still pending, and
                // running `publishCurrentDevice` on a destroyed model).
                // Transient failures recover instead via `fetchDevices(true)`
                // in `getDevicesForContact`, and via a fresh server fetch on
                // the next reload.
                if (e === null) {
                    this.#last_fetch_failed = true;
                    log.error(`Timeout error while fetching OMEMO devices for ${this.get('jid')}`);
                } else if (
                    u.isElement(e) &&
                    (await parsers.parseErrorStanza(/** @type {Element} */ (e))) instanceof errors.ItemNotFoundError
                ) {
                    // An authoritative "no such node" — the contact simply has
                    // no device list for this OMEMO version. Not a failure, so
                    // we don't keep retrying on every send.
                    this.#last_fetch_failed = false;
                    log.debug(`No OMEMO devices found for ${this.get('jid')}`);
                } else {
                    this.#last_fetch_failed = true;
                    log.error(`Could not fetch OMEMO devices for ${this.get('jid')}`);
                    log.error(e);
                }
            }
            const bare_jid = _converse.session.get('bare_jid');
            if (this.get('jid') === bare_jid) {
                // Without knowing what's on the server's list, we'd remove our other devices from it.
                if (!this.#last_fetch_failed && api.connection.authenticated()) {
                    this.publishCurrentDevice(ids);
                } else {
                    this.#setUnlisted(true);
                }
            }
        } else {
            this.#last_fetch_failed = false;
        }
    }

    /**
     * @param {boolean} [refresh=false] - Discard any previously memoized
     *      result and fetch the devices anew. Used to recover from a state
     *      where an earlier fetch failed or the contact had not yet published
     *      their device list.
     */
    fetchDevices(refresh = false) {
        if (refresh) {
            this._devices_promise = undefined;
        }
        if (this._devices_promise === undefined) {
            this._devices_promise = /** @type {Promise<void>} */ (
                new Promise((resolve) => {
                    this.devices.fetch({
                        success: (c) => {
                            this.loaded.resolve(true);
                            resolve(this.onDevicesFound(c));
                        },
                        error: (_, e) => {
                            log.error(e);
                            this.loaded.resolve(false);
                            resolve();
                        },
                    });
                })
            );
        }
        return this._devices_promise;
    }

    /**
     * @returns {Promise<string>}
     */
    async getOwnDeviceId() {
        const { omemo_store } = _converse.state;
        let device_id = omemo_store.get('device_id');
        if (!device_id) {
            // No bundle at all. Generate one (creates device in legacy list)
            await omemo_store.generateBundle();
            device_id = omemo_store.get('device_id');
        }
        if (!this.devices.get(device_id)) {
            // generateBundle always creates the device in the legacy collection.
            // For the v2 list we create a bare entry so publishDevices() includes us.
            await this.ensureDevice(device_id);
        }
        return device_id;
    }

    /**
     * Stores whether our own device still has to be put on the server's list,
     * so that a later session does it if this one can't.
     * @param {boolean} is_unlisted
     */
    #setUnlisted(is_unlisted) {
        // It's not in a collection any more if the user has logged out meanwhile.
        if (this.collection && !!this.get('is_unlisted') !== is_unlisted) this.save({ is_unlisted });
    }

    /**
     * Fetches our own device list again, and puts our device on it, if that failed before.
     */
    async recover() {
        await this.initialized;
        if (this.#last_fetch_failed || this.get('is_unlisted')) await this.fetchDevices(true);
    }

    /**
     * Adds our own device to the server's list, if it isn't there. A failure is
     * logged, and made up for by {@link DeviceList#recover}.
     * @param {string[]} device_ids - The ids on the server's list
     */
    async publishCurrentDevice(device_ids) {
        try {
            await this.#publishCurrentDevice(device_ids);
        } catch (e) {
            log.error(`Could not publish our own OMEMO device: ${e}`);
        }
    }

    /**
     * @param {string[]} device_ids
     */
    async #publishCurrentDevice(device_ids) {
        const bare_jid = _converse.session.get('bare_jid');
        if (this.get('jid') !== bare_jid) {
            return; // We only publish for ourselves.
        }
        await api.omemo.session.restore();

        if (!_converse.state.omemo_store) {
            // Happens during tests. The connection gets torn down
            // before publishCurrentDevice has time to finish.
            log.debug('publishCurrentDevice: omemo_store is not defined, likely a timing issue');
            return;
        }
        if (!device_ids.includes(await this.getOwnDeviceId())) {
            this.#setUnlisted(true);
            if ((await this.publishDevices()) === false) return;
        }
        this.#setUnlisted(false);
    }

    /**
     * @returns {Promise<import('./device').default[]>}
     */
    async fetchDevicesFromServer() {
        const bare_jid = _converse.session.get('bare_jid');
        const node = this.isV2() ? Strophe.NS.OMEMO2_DEVICELIST : Strophe.NS.OMEMO_DEVICELIST;
        const stanza = stx`
            <iq type='get' from='${bare_jid}' to='${this.get('jid')}' xmlns="jabber:client">
                <pubsub xmlns='${Strophe.NS.PUBSUB}'>
                    <items node='${node}'/>
                </pubsub>
            </iq>`;

        const iq = await api.sendIQ(stanza);

        let device_ids;
        if (this.isV2()) {
            const selector = `devices[xmlns="${Strophe.NS.OMEMO2}"] device`;
            device_ids = sizzle(selector, iq).map((d) => d.getAttribute('id'));
        } else {
            const selector = `list[xmlns="${Strophe.NS.OMEMO}"] device`;
            device_ids = sizzle(selector, iq).map((d) => d.getAttribute('id'));
        }

        return Promise.all(device_ids.map((id) => this.ensureDevice(id)));
    }

    /**
     * Sends an IQ stanza to the current user's "devices" PEP node to
     * ensure that all devices are published for potential chat partners to see.
     * See: https://xmpp.org/extensions/attic/xep-0384-0.3.0.html#usecases-announcing
     */
    publishDevices() {
        const active_devices = this.devices.filter((d) => d.get('active'));
        let item;
        if (this.isV2()) {
            item = stx`
                <item id='current'>
                    <devices xmlns='${Strophe.NS.OMEMO2}'>
                        ${active_devices.map((d) => stx`<device id='${d.get('id')}'/>`)}
                    </devices>
                </item>`;
        } else {
            item = stx`
                <item id='current'>
                    <list xmlns='${Strophe.NS.OMEMO}'>
                        ${active_devices.map((d) => stx`<device id='${d.get('id')}'/>`)}
                    </list>
                </item>`;
        }
        const node = this.isV2() ? Strophe.NS.OMEMO2_DEVICELIST : Strophe.NS.OMEMO_DEVICELIST;
        const options = { access_model: 'open' };
        return api.pubsub.publish(null, node, item, options, false);
    }

    /**
     * @param {string[]} device_ids
     */
    async removeOwnDevices(device_ids) {
        const bare_jid = _converse.session.get('bare_jid');
        if (this.get('jid') !== bare_jid) {
            throw new Error("Cannot remove devices from someone else's device list");
        }
        await Promise.all(
            device_ids
                .map((id) => this.devices.get(id))
                .map(
                    (d) =>
                        /** @type {Promise<void>} */ (
                            new Promise((resolve) =>
                                d.destroy({
                                    success: resolve,
                                    error: (_, e) => {
                                        log.error(e);
                                        resolve();
                                    },
                                }),
                            )
                        ),
                ),
        );
        return this.publishDevices();
    }
}

export default DeviceList;
