import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { errors, sizzle, u } = converse.env;

describe('The Registration Form', function () {
    afterEach(() => {
        // Remove the hash
        history.pushState('', document.title, window.location.pathname + window.location.search);
    });

    it(
        'is not available unless allow_registration=true',
        mock.initConverse(
            converse,
            ['chatBoxesInitialized'],
            { auto_login: false, allow_registration: false },
            async function (_converse) {
                mock.toggleControlBox(_converse);
                const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
                expect(cbview.querySelectorAll('a.register-account').length).toBe(0);
            },
        ),
    );

    it(
        'can be opened by clicking on the registration tab',
        mock.initConverse(
            converse,
            ['chatBoxesInitialized'],
            { auto_login: false, allow_registration: true },
            async function (_converse) {
                const toggle = await u.waitUntil(() => document.querySelector('.toggle-controlbox'));
                if (!u.isVisible(document.querySelector('#controlbox'))) {
                    if (!u.isVisible(toggle)) {
                        u.removeClass('hidden', toggle);
                    }
                    toggle.click();
                }
                const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
                expect(cbview.querySelector('converse-registration-form')).toBe(null);

                const register_link = await u.waitUntil(() => cbview.querySelector('a.register-account'));
                expect(register_link.textContent).toBe('Create an account');
                register_link.click();

                expect(cbview.querySelector('converse-registration-form')).toBeDefined();
            },
        ),
    );

    it(
        "allows the user to choose an XMPP provider's domain",
        mock.initConverse(
            converse,
            ['chatBoxesInitialized'],
            { auto_login: false, discover_connection_methods: false, allow_registration: true, xmpp_providers_url: '' },
            async function (_converse) {
                const { api } = _converse;

                const toggle = await u.waitUntil(() => document.querySelector('.toggle-controlbox'));
                toggle.click();

                const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
                await u.waitUntil(() => u.isVisible(cbview));

                (await u.waitUntil(() => cbview.querySelector('.toggle-register-login'))).click();

                const registerview = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                vi.spyOn(api.account.form, 'get').mockReturnValue(new Promise(() => {}));
                spyOn(registerview, 'onProviderChosen').and.callThrough();
                spyOn(registerview, 'fetchRegistrationForm').and.callThrough();

                // Check the form layout
                const form = cbview.querySelector('#converse-register');
                expect(form.querySelectorAll('input').length).toEqual(2);
                expect(form.querySelectorAll('input')[0].getAttribute('name')).toEqual('domain');
                expect(sizzle('input:last', form).pop().getAttribute('type')).toEqual('submit');
                // Check that the input[type=domain] input is required
                const submit_button = form.querySelector('input[type=submit]');
                submit_button.click();
                expect(registerview.onProviderChosen).not.toHaveBeenCalled();

                // Check that the form is accepted if input[type=domain] has a value
                form.querySelector('input[name=domain]').value = 'conversejs.org';
                submit_button.click();
                expect(registerview.onProviderChosen).toHaveBeenCalled();
                expect(registerview.fetchRegistrationForm).toHaveBeenCalled();

                api.connection.destroy();
            },
        ),
    );

    it(
        'shows a provider list when xmpp_providers_url is set',
        mock.initConverse(
            converse,
            ['chatBoxesInitialized'],
            { auto_login: false, discover_connection_methods: false, allow_registration: true },
            async function (_converse) {
                const { api } = _converse;

                const toggle = await u.waitUntil(() => document.querySelector('.toggle-controlbox'));
                toggle.click();

                const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
                await u.waitUntil(() => u.isVisible(cbview));

                (await u.waitUntil(() => cbview.querySelector('.toggle-register-login'))).click();

                const registerview = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                vi.spyOn(api.account.form, 'get').mockReturnValue(new Promise(() => {}));
                spyOn(registerview, 'fetchRegistrationForm').and.callThrough();

                // Check the form layout - should have no domain input
                const form = cbview.querySelector('#converse-register');
                expect(form).toBeDefined();
                expect(form.querySelector('input[name=domain]')).toBeNull();

                // Select a provider via the provider list
                registerview.onProviderSelected('conversejs.org');
                expect(registerview.fetchRegistrationForm).toHaveBeenCalled();

                api.connection.destroy();
            },
        ),
    );

    it(
        'lets the user enter a provider domain manually alongside the provider list',
        mock.initConverse(
            converse,
            ['chatBoxesInitialized'],
            { auto_login: false, discover_connection_methods: false, allow_registration: true },
            async function (_converse) {
                const { api } = _converse;

                const toggle = await u.waitUntil(() => document.querySelector('.toggle-controlbox'));
                toggle.click();

                const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
                await u.waitUntil(() => u.isVisible(cbview));

                (await u.waitUntil(() => cbview.querySelector('.toggle-register-login'))).click();

                const registerview = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                spyOn(registerview, 'fetchRegistrationForm').and.callThrough();

                // The manual-entry form is collapsed by default
                const form = cbview.querySelector('#converse-register');
                expect(form.querySelector('input[name=domain]')).toBeNull();

                // Expanding the disclosure reveals the domain input
                const toggle_link = form.querySelector('.manual-registration-domain__toggle a');
                expect(toggle_link).not.toBeNull();
                toggle_link.click();

                const domain_input = await u.waitUntil(() =>
                    cbview.querySelector('.manual-registration-domain__form input[name=domain]'),
                );
                expect(domain_input).not.toBeNull();

                // Submitting the manual form fetches the registration form
                domain_input.value = 'conversejs.org';
                cbview.querySelector('.manual-registration-domain__form').requestSubmit();
                expect(registerview.fetchRegistrationForm).toHaveBeenCalled();

                api.connection.destroy();
            },
        ),
    );

    describe('fetched with api.account.form', function () {
        const settings = {
            auto_login: false,
            view_mode: 'fullscreen',
            discover_connection_methods: false,
            allow_registration: true,
            xmpp_providers_url: '',
        };

        /**
         * Opens the registration form and chooses conversejs.org, with the
         * server's form (or failure) stubbed.
         * @param {any} _converse
         * @param {any} form - What the server sends, or an Error for a failure
         */
        async function chooseProvider(_converse, form) {
            const { api } = _converse;
            const get = vi.spyOn(api.account.form, 'get');
            if (form instanceof Error) get.mockRejectedValue(form);
            else get.mockResolvedValue(form);
            const cbview = await u.waitUntil(() => api.controlbox.get());
            (await u.waitUntil(() => cbview.querySelector('.toggle-register-login'))).click();
            const view = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
            view.querySelector('input[name=domain]').value = 'conversejs.org';
            view.querySelector('input[type=submit]').click();
            return { view, get };
        }

        const form = (fields, extra = {}) => ({
            id: 'f1',
            domain: 'conversejs.org',
            captcha: false,
            urls: [],
            fields,
            ...extra,
        });

        // As api.account.form gives them: parsers.parseXForm's shape.
        const username = { var: 'username', label: 'username', type: 'text', required: true, readonly: false };
        const password = { var: 'password', label: 'password', type: 'password', required: true, readonly: false };

        it(
            "renders a legacy form's fields, by their names",
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { view, get } = await chooseProvider(
                    _converse,
                    form(
                        [
                            username,
                            password,
                            { var: 'email', label: 'email', type: 'email', required: true, readonly: false },
                        ],
                        {
                            instructions: 'Please choose a username, password and provide your email address',
                        },
                    ),
                );
                expect(get).toHaveBeenCalledWith({ domain: 'conversejs.org', service_url: undefined });

                await u.waitUntil(() => view.querySelectorAll('input').length === 5);
                expect(view.querySelector('.instructions').textContent).toBe(
                    'Please choose a username, password and provide your email address',
                );
                expect(view.querySelector('input[name=password]').type).toBe('password');
                expect(view.querySelector('input[name=email]').type).toBe('email');
                expect(view.querySelectorAll('input[required]').length).toBe(3);
                expect(view.querySelectorAll('input[type=submit]').length).toBe(1);
                expect(view.querySelectorAll('input[type=button]').length).toBe(1);
            }),
        );

        it(
            'renders a CAPTCHA as an image, with an input for its text',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const ocr = {
                    var: 'ocr',
                    label: 'Enter the text you see',
                    required: true,
                    readonly: false,
                    uri: { type: 'image/png', data: 'iVBORw0KGgo=' },
                };
                const { view } = await chooseProvider(
                    _converse,
                    form([{ ...username, label: 'User' }, { ...password, label: 'Password' }, ocr], { captcha: true }),
                );
                await u.waitUntil(() => view.querySelectorAll('#converse-register input[required]').length === 3);
                expect(view.querySelector('img').getAttribute('src')).toBe('data:image/png;base64,iVBORw0KGgo=');
                expect(view.querySelector('input[name=ocr]')).not.toBe(null);
            }),
        );

        it(
            'submits what the user filled in, and logs in once registered',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                const { view } = await chooseProvider(_converse, form([username, password]));
                const submit = vi.spyOn(api.account.form, 'submit').mockResolvedValue({ jid: 'romeo@conversejs.org' });
                const login = vi.spyOn(api.user, 'login').mockResolvedValue(undefined);

                (await u.waitUntil(() => view.querySelector('input[name=username]'))).value = 'romeo';
                view.querySelector('input[name=password]').value = '123&456';
                view.querySelector('input[type=submit]').click();

                await u.waitUntil(() => login.mock.calls.length);
                expect(submit).toHaveBeenCalledWith(
                    'f1',
                    { username: 'romeo', password: '123&456' },
                    { token: undefined },
                );
                expect(login).toHaveBeenCalledWith('romeo@conversejs.org', '123&456');
            }),
        );

        it(
            'renders why the server refused, and keeps the form to try again',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                const { view } = await chooseProvider(_converse, form([username, password]));
                const submit = vi
                    .spyOn(api.account.form, 'submit')
                    .mockRejectedValue(
                        new errors.RegistrationError(
                            'rate-limited',
                            'The server allows no more registrations from here for now',
                            { text: 'Too many CAPTCHA requests' },
                        ),
                    );

                (await u.waitUntil(() => view.querySelector('input[name=username]'))).value = 'romeo';
                view.querySelector('input[name=password]').value = 'secret';
                view.querySelector('input[type=submit]').click();

                const alert = await u.waitUntil(() => view.querySelector('.alert'));
                expect(alert.textContent.trim()).toBe('Registration failed.\nToo many CAPTCHA requests');

                submit.mockRejectedValue(new errors.RegistrationError('conflict', 'exists'));
                view.querySelector('input[type=submit]').click();
                await u.waitUntil(() => view.querySelector('.alert').textContent.includes('different username'));
                expect(submit).toHaveBeenCalledTimes(2);
            }),
        );

        it(
            'takes an XMPP address for the provider, and shows its domain',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                const get = vi.spyOn(api.account.form, 'get').mockResolvedValue(form([username, password]));
                const cbview = await u.waitUntil(() => api.controlbox.get());
                (await u.waitUntil(() => cbview.querySelector('.toggle-register-login'))).click();
                const view = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                view.querySelector('input[name=domain]').value = 'Romeo@ConverseJS.org';
                view.querySelector('input[type=submit]').click();

                await u.waitUntil(() => view.querySelector('input[name=username]'));
                expect(get).toHaveBeenCalledWith({ domain: 'conversejs.org', service_url: undefined });
                expect(view.querySelector('legend').textContent).toContain('conversejs.org');
                expect(view.querySelector('legend').textContent).not.toContain('romeo');
            }),
        );

        it(
            'fetches a new form when the connection is lost while submitting',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                const { view, get } = await chooseProvider(_converse, form([username, password]));
                vi.spyOn(api.account.form, 'submit').mockRejectedValue(new errors.RegistrationError('closed', 'gone'));
                get.mockResolvedValue(form([username, password], { id: 'f2' }));

                (await u.waitUntil(() => view.querySelector('input[name=username]'))).value = 'romeo';
                view.querySelector('input[name=password]').value = 'secret';
                view.querySelector('input[type=submit]').click();

                await u.waitUntil(() => view.form?.id === 'f2');
                expect(get).toHaveBeenCalledTimes(2);
                expect(view.querySelector('.alert').textContent).toContain('The connection to the provider was lost');
            }),
        );

        it(
            "drops a form that arrives after the user chose another provider, and doesn't wait for it",
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                /** @type {(form: any) => void} */
                let answer;
                const { view, get } = await chooseProvider(_converse, new Promise((r) => (answer = r)));
                const close = vi.spyOn(api.account.form, 'close');

                // What "Choose a different provider" does.
                view.renderProviderChoiceForm(new Event('click'));
                answer(await form([username, password], { id: 'late' }));
                await u.waitUntil(() => close.mock.calls.length);

                expect(close).toHaveBeenCalledWith('late');
                expect(view.form).toBe(null);
                expect(view.querySelector('input[name=domain]')).not.toBe(null);
                expect(get).toHaveBeenCalledTimes(1);
            }),
        );

        it(
            "tells the user when the provider doesn't support registration",
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { view } = await chooseProvider(_converse, new errors.RegistrationError('unsupported', 'no IBR'));
                const alert = await u.waitUntil(() => view.querySelector('.alert'));
                expect(alert.textContent).toContain('does not support in band account registration');
                expect(view.querySelector('input[name=domain]')).not.toBe(null);
            }),
        );

        it(
            'lets you choose a different provider, closing the form',
            mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                const { api } = _converse;
                const { view } = await chooseProvider(_converse, form([username, password]));
                const close = vi.spyOn(api.account.form, 'close');

                await u.waitUntil(() => view.querySelectorAll('#converse-register input[required]').length === 2);
                const button = await u.waitUntil(() => view.querySelector('.btn-secondary'));
                expect(button.value).toBe('Choose a different provider');
                button.click();

                await u.waitUntil(() => view.querySelector('input[name="domain"]'));
                expect(view.querySelectorAll('input[required]').length).toBe(1);
                expect(close).toHaveBeenCalledWith('f1');
            }),
        );

        describe('with an invite', function () {
            const invites = { invites: true };
            const refused = new errors.RegistrationError('invalid-token', 'refused', { text: 'Invalid or expired.' });
            const actionHash = (uri) => `#converse/action?uri=${encodeURIComponent(uri)}`;

            /** Opens the page's link as a page load does, or while it's open. */
            const loadWith = (hash) => history.replaceState(null, '', `${location.pathname}${hash}`);

            /**
             * Follows a link while logged out, with the server's form stubbed.
             * @param {any} _converse
             * @param {string} hash
             */
            async function follow(_converse, hash) {
                const { api } = _converse;
                const get = vi.spyOn(api.account.form, 'get').mockResolvedValue(form([username, password], invites));
                const cbview = await u.waitUntil(() => api.controlbox.get());
                location.hash = hash;
                const view = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                return { view, get };
            }

            it(
                'only asks for a code if the server takes them',
                mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { view, get } = await chooseProvider(_converse, form([username, password]));
                    await u.waitUntil(() => view.querySelector('input[name=username]'));
                    expect(view.querySelector('.invite-code')).toBe(null);

                    get.mockResolvedValue(form([username, password], invites));
                    view.fetchRegistrationForm('conversejs.org');
                    await u.waitUntil(() => view.querySelector('.invite-code'));
                }),
            );

            it(
                'keeps the form and its values when the code is refused, and shows why at the field',
                mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { api } = _converse;
                    const { view } = await chooseProvider(_converse, form([username, password], invites));
                    const submit = vi.spyOn(api.account.form, 'submit');

                    (await u.waitUntil(() => view.querySelector('input[name=username]'))).value = 'romeo';
                    view.querySelector('input[name=password]').value = 'secret';

                    // Without a code, the server may want one.
                    submit.mockRejectedValue(new errors.RegistrationError('not-allowed', 'no'));
                    view.querySelector('input[type=submit]').click();
                    const feedback = await u.waitUntil(() => view.querySelector('.invalid-feedback'));
                    expect(feedback.textContent).toContain('You may need an invite code');
                    expect(document.activeElement).toBe(view.querySelector('.invite-code'));

                    submit.mockRejectedValue(refused);
                    view.querySelector('.invite-code').value = ' t0k3n ';
                    view.querySelector('input[type=submit]').click();
                    await u.waitUntil(() => view.querySelector('.invalid-feedback')?.textContent.includes('expired'));
                    expect(submit).toHaveBeenLastCalledWith(
                        'f1',
                        { username: 'romeo', password: 'secret' },
                        { token: 't0k3n' },
                    );
                    expect(view.querySelector('.alert')).toBe(null);
                    expect(view.querySelector('input[name=username]').value).toBe('romeo');
                    expect(view.querySelector('input[name=password]').value).toBe('secret');
                }),
            );

            it(
                'from a link to this page fills in the code, and leaves the address bar',
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, registration_domain: 'conversejs.org' },
                    async function (_converse) {
                        const { view, get } = await follow(_converse, '#converse/register?token=a%2Fb+c');
                        const input = await u.waitUntil(() => view.querySelector('.invite-code'));
                        expect(input.value).toBe('a/b+c');
                        expect(view.querySelector('#converse-invite-code-help')).toBe(null);
                        expect(location.hash).toBe('');
                        expect(get).toHaveBeenCalledTimes(1);

                        // Another link, with the form open.
                        location.hash = '#converse/register?token=other';
                        await u.waitUntil(() => view.querySelector('.invite-code')?.value === 'other');
                    },
                ),
            );

            it('from an xmpp: link the page was opened with sets the domain and username', async function () {
                loadWith(actionHash('xmpp:Juliet@conversejs.org?register;preauth=t0k3n'));
                await mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { api } = _converse;
                    vi.spyOn(api.account.form, 'get').mockResolvedValue(form([username, password], invites));
                    const cbview = await u.waitUntil(() => api.controlbox.get());
                    // It asks first, before connecting to the link's server.
                    const modal = await u.waitUntil(() => document.querySelector('converse-confirm-modal'));
                    await u.waitUntil(() => modal.textContent.includes('conversejs.org'));
                    expect(cbview.querySelector('converse-registration-form')).toBe(null);
                    modal.querySelector('button[type=submit]').click();
                    const view = await u.waitUntil(() => cbview.querySelector('converse-registration-form'));
                    const input = await u.waitUntil(() => view.querySelector('input[name=username]'));
                    expect(view.domain).toBe('conversejs.org');
                    expect(input.value).toBe('juliet');
                    expect(input.readOnly).toBe(true);
                    expect(view.querySelector('.invite-code').value).toBe('t0k3n');
                    expect(location.hash).toBe('');

                    // A whole address names the same provider.
                    await view.fetchRegistrationForm('romeo@ConverseJS.org');
                    expect(view.domain).toBe('conversejs.org');
                    expect(view.invite.token).toBe('t0k3n');

                    // The invite isn't for another provider.
                    view.fetchRegistrationForm('capulet.lit');
                    await u.waitUntil(() => view.querySelector('.invite-code')?.value === '');
                    expect(view.querySelector('#converse-invite-code-help')).not.toBe(null);
                    expect(view.querySelector('input[name=username]').readOnly).toBe(false);
                })();
            });

            it(
                "never overrides registration_domain with a link's",
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, registration_domain: 'conversejs.org' },
                    async function (_converse) {
                        const { view, get } = await follow(
                            _converse,
                            actionHash('xmpp:capulet.lit?register;preauth=t0k3n'),
                        );
                        const input = await u.waitUntil(() => view.querySelector('.invite-code'));
                        expect(view.querySelector('.alert').textContent).toContain('This invite is for capulet.lit');
                        expect(input.value).toBe('');
                        expect(get.mock.calls.map(([options]) => options.domain)).toEqual(['conversejs.org']);
                    },
                ),
            );

            it(
                "no longer fixes the username once the invite's own code is refused",
                mock.initConverse(converse, ['chatBoxesInitialized'], settings, async function (_converse) {
                    const { api } = _converse;
                    vi.spyOn(api, 'confirm').mockResolvedValue(true);
                    const { view } = await follow(
                        _converse,
                        actionHash('xmpp:juliet@conversejs.org?register;preauth=t0k3n'),
                    );
                    const input = await u.waitUntil(() => view.querySelector('input[name=username]'));
                    expect(input.readOnly).toBe(true);

                    vi.spyOn(api.account.form, 'submit').mockRejectedValue(refused);
                    view.querySelector('input[name=password]').value = 'secret';
                    view.querySelector('input[type=submit]').click();
                    await u.waitUntil(() => view.querySelector('.invalid-feedback'));
                    expect(input.readOnly).toBe(false);
                    expect(input.value).toBe('juliet');
                }),
            );

            it(
                'fetches the form again with the code if the server withholds its fields',
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, registration_domain: 'conversejs.org' },
                    async function (_converse) {
                        const { api } = _converse;
                        const withheld = { ...form([], invites), id: 'withheld' };
                        const close = vi.spyOn(api.account.form, 'close');
                        const get = vi.spyOn(api.account.form, 'get').mockImplementation(async ({ token }) => {
                            if (token === 'wrong') throw refused;
                            return token ? form([username, password], invites) : withheld;
                        });
                        const cbview = await u.waitUntil(() => api.controlbox.get());
                        location.hash = '#converse/register?token=wrong';
                        await u.waitUntil(() => cbview.querySelector('.invalid-feedback'));

                        cbview.querySelector('.invite-code').value = 't0k3n';
                        cbview.querySelector('input[type=submit]').click();
                        await u.waitUntil(() => cbview.querySelector('input[name=username]'));
                        expect(get.mock.lastCall[0].token).toBe('t0k3n');
                        expect(close).toHaveBeenLastCalledWith('withheld');
                    },
                ),
            );

            it(
                'opens a closed control box',
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, view_mode: 'overlayed', show_controlbox_by_default: false },
                    async function (_converse) {
                        const { api } = _converse;
                        vi.spyOn(api.account.form, 'get').mockResolvedValue(form([username, password], invites));
                        expect(document.querySelector('converse-controlbox')).toBe(null);
                        location.hash = '#converse/register?token=t0k3n';
                        await u.waitUntil(() => document.querySelector('converse-registration-form'));
                    },
                ),
            );

            it('is refused if the page load logs the user in', async function () {
                loadWith('#converse/register?token=t0k3n');
                const login = { auto_login: true, jid: 'romeo@montague.lit/orchard', password: 'secret' };
                await mock.initConverse(converse, [], { ...settings, ...login }, async function (_converse) {
                    const { api, state } = _converse;
                    await u.waitUntil(() => api.toast.get('registration-invite'));
                    expect(state.chatboxes.get('controlbox').get('active-form')).not.toBe('register');
                    api.toast.remove('registration-invite');
                })();
            });

            it(
                'keeps the form of a link followed while an earlier one is being submitted',
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, registration_domain: 'conversejs.org' },
                    async function (_converse) {
                        const { api } = _converse;
                        const { view, get } = await follow(_converse, '#converse/register?token=first');
                        await u.waitUntil(() => view.querySelector('.invite-code'));
                        let fail;
                        vi.spyOn(api.account.form, 'submit').mockReturnValue(
                            new Promise((_, reject) => (fail = reject)),
                        );
                        const submitted = view.submitRegistrationForm(view.querySelector('form'));

                        get.mockResolvedValue({ ...form([username, password], invites), id: 'f2' });
                        location.hash = '#converse/register?token=second';
                        await u.waitUntil(() => view.form?.id === 'f2');
                        fail(new errors.RegistrationError('timeout', 'no answer'));
                        await submitted;
                        expect(view.form?.id).toBe('f2');
                        expect(view.querySelector('.alert')).toBe(null);
                    },
                ),
            );

            it(
                "doesn't open the form if registration is turned off",
                mock.initConverse(
                    converse,
                    ['chatBoxesInitialized'],
                    { ...settings, allow_registration: false },
                    async function (_converse) {
                        const { api } = _converse;
                        const cbview = await u.waitUntil(() => api.controlbox.get());
                        location.hash = '#converse/register?token=t0k3n';
                        await u.waitUntil(() => api.toast.get('registration-invite'));
                        expect(cbview.querySelector('converse-registration-form')).toBe(null);
                        expect(location.hash).toBe('');
                    },
                ),
            );
        });
    });
});
