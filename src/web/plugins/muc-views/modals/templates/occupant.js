import 'shared/avatar/avatar.js';
import { __ } from 'i18n';
import { html } from 'lit';
import 'shared/components/copy-button.js';

import '../styles/occupant.scss';

/**
 * @param {import('../occupant').default} el
 */
export default (el) => {
    const model = el.model ?? el.message;
    const jid = model?.get('jid');
    const vcard = el.getVcard();
    const nick = model.get('nick');
    const occupant_id = model.get('occupant_id');
    const role = el.model?.get('role');
    const affiliation = el.model?.get('affiliation');
    const hats = el.model?.get('hats')?.length ? el.model.get('hats') : [];
    const muc = el.model.collection.chatroom;
    const may_moderate = muc.getAllowedCommands().includes('modtools');

    return html`
        <div class="row">
            <div class="col-auto">
                <converse-avatar
                    .model=${el.model}
                    class="avatar modal-avatar"
                    name="${el.model.getDisplayName()}"
                    nonce=${vcard?.get('vcard_updated')}
                    height="120"
                    width="120"
                ></converse-avatar>
            </div>
            <div class="col-12 mt-3">
                <ul class="occupant-details list-unstyled">
                    <li class="row align-items-center mb-2">
                        <div class="col-auto text-start"><strong>${__('Nickname')}:</strong></div>
                        <div class="col text-end">${nick}</div>
                    </li>
                    <li class="row align-items-center mb-2">
                        <div class="col-auto text-start"><strong>${__('XMPP Address')}:</strong></div>
                        <div class="col text-end">
                            ${
                                jid
                                    ? html`<span class="d-inline-flex align-items-center gap-1">
                                          <a class="text-break" href="#" @click="${el.openChat}">${jid}</a>
                                          <converse-copy-button
                                              .text=${jid}
                                              label="${__('Copy address to clipboard')}"
                                          ></converse-copy-button>
                                      </span>`
                                    : ''
                            }
                        </div>
                    </li>
                    <li class="row align-items-center mb-2">
                        <div class="col-auto text-start"><strong>${__('Affiliation')}:</strong></div>
                        <div class="col text-end">
                            ${affiliation}&nbsp;
                            ${
                                may_moderate
                                    ? html` <a
                                          href="#"
                                          data-form="affiliation-form"
                                          class="toggle-form"
                                          @click=${(/** @type {Event} */ ev) => el.toggleForm(ev)}
                                          ><converse-icon class="fa fa-wrench" size="1em"></converse-icon>
                                      </a>`
                                    : ''
                            }
                        </div>
                        ${
                            el.show_affiliation_form
                                ? html`<div class="row mt-2">
                                      <converse-muc-affiliation-form
                                          jid=${jid}
                                          .muc=${muc}
                                          affiliation=${affiliation}
                                      ></converse-muc-affiliation-form>
                                  </div>`
                                : ''
                        }
                    </li>
                    <li class="row align-items-center mb-2">
                        <div class="col-auto text-start"><strong>${__('Role')}:</strong></div>
                        <div class="col text-end">
                            ${role}&nbsp;
                            ${
                                may_moderate && role
                                    ? html` <a
                                          href="#"
                                          data-form="row-form"
                                          class="toggle-form"
                                          @click=${(/** @type {Event} */ ev) => el.toggleForm(ev)}
                                          ><converse-icon class="fa fa-wrench" size="1em"></converse-icon>
                                      </a>`
                                    : ''
                            }
                        </div>
                        ${el.show_role_form ? html`<div class="row mt-2"><converse-muc-role-form jid=${jid} .muc=${muc} role=${role}></converse-muc-role-form></div>` : ''}
                    </li>
                    <li class="row align-items-center mb-2">
                        <div class="col-auto text-start"><strong>${__('Hats')}:</strong></div>
                        <div class="col text-end">${hats.map((hat) => hat.title).join(', ')}</div>
                    </li>
                    ${
                        occupant_id
                            ? html`<li class="row align-items-center mb-2">
                                  <div class="col-auto text-start"><strong>${__('Occupant Id')}:</strong></div>
                                  <div class="col occupant-id-value">
                                      <span class="text-truncate text-occupant-id" title="${occupant_id}"
                                          >${occupant_id}</span
                                      >
                                      <converse-copy-button .text=${occupant_id}></converse-copy-button>
                                  </div>
                              </li>`
                            : ''
                    }
                </ul>
            </div>
        </div>
    `;
};
