import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import log from '@converse/log';
import { sendPing } from '../../shared/actions.js';
import { setLastStanzaDate } from './utils.js';

const { Strophe, u } = converse.env;

export default {
    /**
     * Pings the entity represented by the passed in JID by sending an IQ stanza to it.
     * @method api.ping
     * @param {string} [jid] - The JID of the service to ping
     *  If the ping is sent out to the user's bare JID and no response is received it will attempt to reconnect.
     * @param {number} [timeout] - The amount of time in
     *  milliseconds to wait for a response. The default is 10000;
     * @param {Object} [options]
     * @param {boolean} [options.reconnect=true] - Whether a ping of our server that times out reconnects
     * @returns {Promise<boolean|null>}
     *  Whether the pinged entity responded with a non-error IQ stanza. For our own server,
     *  whether it responded at all, since an error from it still shows the connection works.
     *  If we already know we're not connected, no ping is sent out and `null` is returned.
     */
    async ping(jid, timeout, { reconnect = true } = {}) {
        if (!api.connection.authenticated()) {
            log.debug("Not pinging when we know we're not authenticated");
            return null;
        }

        // XXX: We could first check here if the server advertised that it supports PING.
        // However, some servers don't advertise while still responding to pings
        // const feature = _converse.disco_entities[_converse.domain].features.findWhere({'var': Strophe.NS.PING});
        setLastStanzaDate(new Date());
        const bare_jid = _converse.session.get('bare_jid');
        jid = jid || Strophe.getDomainFromJid(bare_jid);
        const result = await sendPing(jid, timeout || 10000);
        if (result === null) {
            log.warn(`Timeout while pinging ${jid}`);
            if (reconnect && jid === Strophe.getDomainFromJid(bare_jid)) {
                api.connection.reconnect();
            }
            return false;
        } else if (u.isErrorStanza(result)) {
            log.error(`Error while pinging ${jid}`);
            log.error(result);
            return jid === Strophe.getDomainFromJid(bare_jid);
        }
        return true;
    },
};
