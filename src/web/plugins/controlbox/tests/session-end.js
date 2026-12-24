import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { Strophe, u } = converse.env;

const getForm = () => document.querySelector('converse-controlbox converse-login-form form');

/** Fills in and submits the login form, as the user does. */
async function submitForm({ trusted, password = 'secret' }) {
    const form = await u.waitUntil(getForm);
    form.querySelector('input[name="jid"]').value = 'romeo@montague.lit';
    form.querySelector('input[name="password"]').value = password;
    form.querySelector('input[name="trusted"]').checked = trusted;
    form.querySelector('button[type="submit"]').click();
}

async function logIn(_converse, trusted) {
    const { api } = _converse;
    // Otherwise the login carries on into the next test.
    const connected = new Promise((resolve) => api.listen.once('connected', resolve));
    await submitForm({ trusted });
    await connected;
    await u.waitUntil(() => document.querySelector('converse-controlbox converse-user-profile'));
}

/** The keys of what is stored of the chats, their messages and the account. */
async function getStoredSession(_converse) {
    const { storage } = _converse;
    const keys = await Promise.all([storage.session, storage.persistent].map((s) => s?.keys() ?? []));
    return keys.flat().filter((k) => /converse\.(chatboxes|messages|bosh-session)-/.test(k));
}

// Tests always clear the cache, so these differ in where it's stored.
const devices = [
    ['an untrusted device', { trusted: false }],
    ['a trusted device', { trusted: true }],
];

['overlayed', 'fullscreen'].forEach((view_mode) => {
    describe(`The login form in ${view_mode} view mode`, function () {
        devices.forEach(([device, { trusted }]) => {
            const settings = {
                auto_login: false,
                allow_registration: false,
                show_controlbox_by_default: true,
                view_mode,
            };

            it(
                `is still shown after a refused login on ${device}`,
                mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { api } = _converse;
                    // Logging in makes a connection of its own, which the server refuses.
                    api.listen.once('connectionInitialized', () => {
                        const connection = api.connection.get();
                        connection._proto._connect = () =>
                            connection._changeConnectStatus(Strophe.Status.AUTHFAIL, null, null);
                    });
                    const disconnected = new Promise((resolve) => api.listen.once('disconnected', resolve));
                    await submitForm({ trusted, password: 'wrong' });
                    await disconnected;

                    const feedback = await u.waitUntil(() => getForm()?.querySelector('.conn-feedback:not(.d-none)'));
                    expect(feedback.textContent).toContain('Your XMPP address and/or password is incorrect');

                    await logIn(_converse, trusted);
                    await api.user.logout();
                    expect(await getStoredSession(_converse)).toEqual([]);
                }),
            );

            it(
                `is shown after logging out on ${device}, with nothing left of the session`,
                mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { api, state } = _converse;
                    await logIn(_converse, trusted);

                    await mock.waitForRoster(_converse, 'current', 1);
                    const jid = mock.cur_names[0].replace(/ /g, '.').toLowerCase() + '@montague.lit';
                    const chat = await api.chats.open(jid);
                    await chat.sendMessage({ body: 'hello' });
                    expect((await getStoredSession(_converse)).join()).toContain(jid);

                    await api.user.logout();
                    await u.waitUntil(getForm);
                    expect(state.chatboxes.map((c) => c.get('id'))).toEqual(['controlbox']);
                    expect(await getStoredSession(_converse)).toEqual([]);

                    await logIn(_converse, trusted);
                    expect(state.chatboxes.map((c) => c.get('id'))).toEqual(['controlbox']);
                }),
            );
        });
    });
});
