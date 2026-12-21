import log from '@converse/log';
import _converse from '../../shared/_converse.js';
import api from '../../shared/api/index.js';
import converse from '../../shared/api/public.js';
import { getCommandError, parseCommandNote, parseCommandResult, parseForCommands } from './utils.js';

const { Strophe, stx } = converse.env;

export default {
    /**
     * @typedef {import('./types').AdHocCommandResult} AdHocCommandResult
     */

    /**
     * The XEP-0050 Ad-Hoc Commands API
     *
     * This API lets you discover ad-hoc commands available for an entity in the XMPP network.
     *
     * @namespace api.adhoc
     * @memberOf api
     */
    adhoc: {
        /**
         * @method api.adhoc.getCommands
         * @param {string} to_jid
         */
        async getCommands(to_jid) {
            try {
                return parseForCommands(await api.disco.items(to_jid, Strophe.NS.ADHOC));
            } catch (e) {
                if (e === null) {
                    log.error(`Error: timeout while fetching ad-hoc commands for ${to_jid}`);
                } else {
                    log.error(`Error while fetching ad-hoc commands for ${to_jid}`);
                    log.error(e);
                }
                return [];
            }
        },

        /**
         * @method api.adhoc.fetchCommandForm
         * @param {string} jid
         * @param {string} node
         * @returns {Promise<AdHocCommandResult>}
         * @throws {StanzaError|TimeoutError} If the entity refused, or didn't answer
         */
        async fetchCommandForm(jid, node) {
            const stanza = stx`
                <iq type="set" to="${jid}" xmlns="jabber:client">
                    <command xmlns="${Strophe.NS.ADHOC}" action="execute" node="${node}"></command>
                </iq>`;
            const result = await api.sendIQ(stanza, null, false);
            const error = await getCommandError(jid, result);
            if (error) throw error;

            return parseCommandResult(result);
        },

        /**
         * @method api.adhoc.runCommand
         * @param {String} jid
         * @param {String} sessionid
         * @param {import('./types').AdHocCommandAction} action
         * @param {String} node
         * @param {Array<{ name: string, value: string|string[] }>} inputs
         * @returns {Promise<Partial<AdHocCommandResult>>} If the command failed, its `error` says why
         */
        async runCommand(jid, sessionid, node, action, inputs) {
            const iq = stx`<iq type="set" to="${jid}" xmlns="jabber:client">
                    <command sessionid="${sessionid}" node="${node}" action="${action}" xmlns="${Strophe.NS.ADHOC}">
                        ${
                            !['cancel', 'prev'].includes(action)
                                ? stx`
                            <x xmlns="${Strophe.NS.XFORM}" type="submit">
                                ${inputs.map(
                                    ({ name, value }) => stx`<field var="${name}">
                                    ${
                                        Array.isArray(value)
                                            ? value.map((v) => stx`<value>${v}</value>`)
                                            : stx`<value>${value}</value>`
                                    }
                                </field>`,
                                )}
                            </x>`
                                : ''
                        }
                    </command>
                </iq>`;

            const result = await api.sendIQ(iq, null, false);
            const error = await getCommandError(jid, result);
            if (error) {
                log.error('Error while trying to execute an ad-hoc command');
                log.error(result ?? error);
                const { __ } = _converse;
                return {
                    status: 'error',
                    error,
                    note:
                        result === null
                            ? /** @type {import('./types').AdHocCommandResultNote} */ ({
                                  text: __('A timeout occurred'),
                                  type: 'error',
                              })
                            : null,
                };
            }

            const command = result.querySelector('command');
            const status = command?.getAttribute('status');
            const resultData = command?.querySelector('x[type=result]');
            return {
                status,
                ...(status === 'executing' || (status === 'completed' && resultData) ? parseCommandResult(result) : {}),
                note: parseCommandNote(command),
            };
        },
    },
};
