import mock from '../../../shared/tests/mock.js';
import converse from '../../../../dist/converse.js';

const { u, Strophe, sizzle } = converse.env;

describe("The 'Add Contact' widget", function () {
    beforeEach(() => {
        // Clear the XMPP providers cache before each test
        u.rosterview.clearXMPPProvidersCache();
    });

    it(
        'opens up an add modal when you click on it',
        mock.initConverse(converse, [], {}, async function (_converse) {
            // Mock fetch to return empty providers (so test focuses on roster domains)
            spyOn(window, 'fetch').and.callFake((url) => {
                if (url.includes('providers')) {
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve([]),
                    });
                }
                return Promise.reject(new Error('Unknown URL'));
            });

            await mock.waitForRoster(_converse, 'all');
            await mock.openControlBox(_converse);

            const cbview = _converse.chatboxviews.get('controlbox');

            const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
            dropdown.querySelector('.add-contact').click();

            const modal = _converse.api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);
            expect(modal.querySelector('form.add-xmpp-contact')).not.toBe(null);

            const input_jid = modal.querySelector('input[name="jid"]');
            const input_name = modal.querySelector('input[name="name"]');
            input_jid.value = 'someone@';

            const groups_input = modal.querySelector('input[name="groups"]');
            groups_input.value = 'Friends, Countrymen';

            const evt = new Event('input');
            input_jid.dispatchEvent(evt);
            await u.waitUntil(() => modal.querySelector('.suggestion-box li')?.textContent === 'someone@montague.lit');
            input_jid.value = 'someone@montague.lit';
            input_name.value = 'Someone';
            modal.querySelector('button[type="submit"]').click();

            const sent_IQs = _converse.api.connection.get().IQ_stanzas;
            const sent_stanza = await u.waitUntil(() =>
                sent_IQs.filter((iq) => sizzle(`iq[type="set"] query[xmlns="${Strophe.NS.ROSTER}"]`, iq).length).pop(),
            );
            expect(sent_stanza).toEqualStanza(stx`
            <iq id="${sent_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <query xmlns="jabber:iq:roster">
                    <item jid="someone@montague.lit" name="Someone">
                        <group>Friends</group>
                        <group>Countrymen</group>
                    </item>
                </query>+
            </iq>`);
        }),
    );

    it(
        'reports success only once the server has accepted the contact',
        mock.initConverse(converse, [], {}, async function (_converse) {
            const { api } = _converse;
            vi.spyOn(window, 'alert').mockImplementation(() => {});
            vi.spyOn(api.toast, 'show');
            await mock.waitForRoster(_converse, 'all');
            await mock.openControlBox(_converse);

            const cbview = _converse.chatboxviews.get('controlbox');
            const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
            dropdown.querySelector('.add-contact').click();

            const modal = api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            const connection = api.connection.get();
            const submit = (jid) => {
                modal.querySelector('input[name="jid"]').value = jid;
                modal.querySelector('button[type="submit"]').click();
                return u.waitUntil(() =>
                    connection.IQ_stanzas.find(
                        (iq) => sizzle(`query[xmlns="${Strophe.NS.ROSTER}"] item[jid="${jid}"]`, iq).length,
                    ),
                );
            };

            // The server refuses the first add
            const refused_iq = await submit('refused@montague.lit');
            expect(api.toast.show).not.toHaveBeenCalled();

            // A second submit while the add is pending sends nothing
            const button = modal.querySelector('button[type="submit"]');
            await u.waitUntil(() => button.disabled);
            modal.querySelector('form').requestSubmit();
            const roster_sets = () =>
                connection.IQ_stanzas.filter((iq) => sizzle(`query[xmlns="${Strophe.NS.ROSTER}"] item`, iq).length);
            connection._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq type="error" id="${refused_iq.getAttribute('id')}" xmlns="jabber:client">
                        <error type="modify"><bad-request xmlns="urn:ietf:params:xml:ns:xmpp-stanzas"/></error>
                    </iq>`,
                ),
            );
            const alert = await u.waitUntil(() => modal.querySelector('.alert-danger'));
            expect(alert.textContent.trim()).toBe('Sorry, something went wrong while adding the contact');
            expect(u.isVisible(modal)).toBe(true);
            expect(modal.querySelector('input[name="jid"]').value).toBe('refused@montague.lit');
            expect(api.toast.show).not.toHaveBeenCalled();
            expect(_converse.state.chatboxes.get('refused@montague.lit')).toBeUndefined();
            expect(_converse.state.roster.get('refused@montague.lit')).toBeUndefined();

            // The server accepts the second
            const accepted_iq = await submit('accepted@montague.lit');
            connection._dataRecv(
                mock.createRequest(
                    _converse,
                    stx`<iq type="result" id="${accepted_iq.getAttribute('id')}" xmlns="jabber:client"/>`,
                ),
            );
            await u.waitUntil(() => !u.isVisible(modal));
            expect(api.toast.show).toHaveBeenCalledWith('contact-added', {
                type: 'success',
                body: 'Contact added successfully',
            });
            await u.waitUntil(() => _converse.state.chatboxes.get('accepted@montague.lit'));
            expect(roster_sets().length).toBe(2);
        }),
    );

    it(
        'integrates with xhr_user_search_url to search for contacts',
        mock.initConverse(converse, [], { xhr_user_search_url: 'http://example.org/?' }, async function (_converse) {
            await mock.waitForRoster(_converse, 'all', 0);

            spyOn(window, 'fetch').and.callFake(() => {
                const json = () => [
                    { 'jid': 'marty@mcfly.net', 'fullname': 'Marty McFly' },
                    { 'jid': 'doc@brown.com', 'fullname': 'Doc Brown' },
                ];
                return Promise.resolve({ json });
            });

            await mock.openControlBox(_converse);
            const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
            cbview.querySelector('.add-contact').click();
            const modal = _converse.api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            const input_el = modal.querySelector('input[name="jid"]');
            input_el.value = 'marty';
            input_el.dispatchEvent(new Event('input'));

            await u.waitUntil(() => modal.querySelector('.suggestion-box li'), 1000);
            expect(modal.querySelectorAll('.suggestion-box li').length).toBe(1);
            const suggestion = modal.querySelector('.suggestion-box li');
            expect(suggestion.textContent.trim()).toBe('Marty McFly <marty@mcfly.net>');

            const el = u.ancestor(suggestion, 'converse-autocomplete');
            el.auto_complete.select(suggestion);

            expect(input_el.value.trim()).toBe('Marty McFly <marty@mcfly.net>');

            modal.querySelector('button[type="submit"]').click();

            const sent_IQs = _converse.api.connection.get().IQ_stanzas;
            const sent_stanza = await u.waitUntil(() =>
                sent_IQs.filter((iq) => sizzle(`iq[type="set"] query[xmlns="${Strophe.NS.ROSTER}"]`, iq).length).pop(),
            );

            expect(sent_stanza).toEqualStanza(stx`
            <iq id="${sent_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <query xmlns="jabber:iq:roster"><item jid="marty@mcfly.net" name="Marty McFly"/></query>
            </iq>`);
        }),
    );

    it(
        'integrates with xhr_user_search_url when results use name instead of fullname',
        mock.initConverse(converse, [], { xhr_user_search_url: 'http://example.org/?' }, async function (_converse) {
            await mock.waitForRoster(_converse, 'all', 0);

            spyOn(window, 'fetch').and.callFake(() => {
                const json = () => [
                    { 'jid': 'marty@mcfly.net', 'name': 'Marty McFly' },
                    { 'jid': 'doc@brown.com', 'name': 'Doc Brown' },
                ];
                return Promise.resolve({ json });
            });

            await mock.openControlBox(_converse);
            const cbview = await u.waitUntil(() => _converse.api.controlbox.get());
            cbview.querySelector('.add-contact').click();
            const modal = _converse.api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            const input_el = modal.querySelector('input[name="jid"]');
            input_el.value = 'marty';
            input_el.dispatchEvent(new Event('input'));

            await u.waitUntil(() => modal.querySelector('.suggestion-box li'), 1000);
            expect(modal.querySelectorAll('.suggestion-box li').length).toBe(1);
            const suggestion = modal.querySelector('.suggestion-box li');
            expect(suggestion.textContent.trim()).toBe('Marty McFly <marty@mcfly.net>');
        }),
    );

    it(
        'shows XMPP provider suggestions when typing a JID',
        mock.initConverse(
            converse,
            [],
            {
                autocomplete_providers_url: 'https://data.xmpp.net/providers/v2/providers-Ds.json',
            },
            async function (_converse) {
                // Mock the providers API response
                const mockProviders = ['conversations.im', 'disroot.org', 'jabber.de', 'jabber.fr'];
                spyOn(window, 'fetch').and.callFake((url) => {
                    if (url.includes('providers')) {
                        return Promise.resolve({
                            ok: true,
                            json: () => Promise.resolve(mockProviders),
                        });
                    }
                    return Promise.reject(new Error('Unknown URL'));
                });

                await mock.waitForRoster(_converse, 'all');
                await mock.openControlBox(_converse);

                const cbview = _converse.chatboxviews.get('controlbox');
                const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
                dropdown.querySelector('.add-contact').click();

                const modal = _converse.api.modal.get('converse-add-contact-modal');
                await u.waitUntil(() => u.isVisible(modal), 1000);

                const input_jid = modal.querySelector('input[name="jid"]');

                // Type a partial JID with @ to trigger domain autocomplete
                input_jid.value = 'testuser@jab';
                input_jid.dispatchEvent(new Event('input'));

                // Wait for suggestions to appear (should include jabber.de and jabber.fr from providers)
                await u.waitUntil(() => modal.querySelectorAll('.suggestion-box li').length >= 1, 2000);

                const suggestions = Array.from(modal.querySelectorAll('.suggestion-box li')).map((li) =>
                    li.textContent.trim(),
                );

                expect(suggestions.length).toBe(2);
                expect(suggestions).toEqual(['testuser@jabber.de', 'testuser@jabber.fr']);

                const jabber_de_suggestion = modal.querySelector('.suggestion-box li');
                const el = u.ancestor(jabber_de_suggestion, 'converse-autocomplete');
                el.auto_complete.select(jabber_de_suggestion);

                // Input should now have the full JID
                expect(input_jid.value).toMatch(/^testuser@jabber/);
            },
        ),
    );

    it(
        'falls back to roster domains when providers API is unavailable',
        mock.initConverse(
            converse,
            [],
            {
                autocomplete_providers_url: 'https://data.xmpp.net/providers/v2/providers-Ds.json',
            },
            async function (_converse) {
                // Mock a failed providers API response
                spyOn(window, 'fetch').and.callFake(() => {
                    return Promise.reject(new Error('Network error'));
                });

                await mock.waitForRoster(_converse, 'all');
                await mock.openControlBox(_converse);

                const cbview = _converse.chatboxviews.get('controlbox');
                const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
                dropdown.querySelector('.add-contact').click();

                const modal = _converse.api.modal.get('converse-add-contact-modal');
                await u.waitUntil(() => u.isVisible(modal), 1000);

                const input_jid = modal.querySelector('input[name="jid"]');

                // Type a partial JID to trigger domain autocomplete
                // The roster mock includes contacts from montague.lit domain
                input_jid.value = 'someone@mon';
                input_jid.dispatchEvent(new Event('input'));

                // Should still show roster domain suggestion even though providers API failed
                await u.waitUntil(
                    () => modal.querySelector('.suggestion-box li')?.textContent?.includes('montague.lit'),
                    2000,
                );

                const suggestion = modal.querySelector('.suggestion-box li');
                expect(suggestion.textContent.trim()).toBe('someone@montague.lit');
            },
        ),
    );

    it(
        'allows disabling provider autocomplete by setting autocomplete_providers_url to empty',
        mock.initConverse(
            converse,
            [],
            {
                autocomplete_providers_url: '',
            },
            async function (_converse) {
                // Track if providers URL was called
                const fetchSpy = spyOn(window, 'fetch').and.callFake(() => {
                    // Return empty response for any fetch call
                    return Promise.resolve({
                        ok: true,
                        json: () => Promise.resolve([]),
                    });
                });

                await mock.waitForRoster(_converse, 'all');
                await mock.openControlBox(_converse);

                const cbview = _converse.chatboxviews.get('controlbox');
                const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
                dropdown.querySelector('.add-contact').click();

                const modal = _converse.api.modal.get('converse-add-contact-modal');
                await u.waitUntil(() => u.isVisible(modal), 1000);

                const input_jid = modal.querySelector('input[name="jid"]');
                input_jid.value = 'someone@mon';
                input_jid.dispatchEvent(new Event('input'));

                // Wait for suggestions from roster domains only
                await u.waitUntil(
                    () => modal.querySelector('.suggestion-box li')?.textContent?.includes('montague.lit'),
                    2000,
                );

                // Verify that no fetch was made to providers URL
                const providerFetchCalls = fetchSpy.calls.all().filter((call) => call.args[0]?.includes?.('providers'));
                expect(providerFetchCalls.length).toBe(0);
            },
        ),
    );

    it(
        'appends locked_domain when adding a contact with just a username',
        mock.initConverse(converse, [], { locked_domain: 'montague.lit' }, async function (_converse) {
            await mock.waitForRoster(_converse, 'all');
            await mock.openControlBox(_converse);

            const cbview = _converse.chatboxviews.get('controlbox');
            const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
            dropdown.querySelector('.add-contact').click();

            const modal = _converse.api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            const input_jid = modal.querySelector('input[name="jid"]');
            input_jid.value = 'juliet';
            const input_name = modal.querySelector('input[name="name"]');
            input_name.value = 'Juliet';
            modal.querySelector('button[type="submit"]').click();

            const sent_IQs = _converse.api.connection.get().IQ_stanzas;
            const sent_stanza = await u.waitUntil(() =>
                sent_IQs.filter((iq) => sizzle(`iq[type="set"] query[xmlns="${Strophe.NS.ROSTER}"]`, iq).length).pop(),
            );
            expect(sent_stanza).toEqualStanza(stx`
            <iq id="${sent_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <query xmlns="jabber:iq:roster">
                    <item jid="juliet@montague.lit" name="Juliet"/>
                </query>
            </iq>`);
        }),
    );

    it(
        'appends default_domain when adding a contact with just a username',
        mock.initConverse(converse, [], { default_domain: 'montague.lit' }, async function (_converse) {
            await mock.waitForRoster(_converse, 'all');
            await mock.openControlBox(_converse);

            const cbview = _converse.chatboxviews.get('controlbox');
            const dropdown = await u.waitUntil(() => cbview.querySelector('.dropdown--contacts'));
            dropdown.querySelector('.add-contact').click();

            const modal = _converse.api.modal.get('converse-add-contact-modal');
            await u.waitUntil(() => u.isVisible(modal), 1000);

            const input_jid = modal.querySelector('input[name="jid"]');
            input_jid.value = 'juliet';
            const input_name = modal.querySelector('input[name="name"]');
            input_name.value = 'Juliet';
            modal.querySelector('button[type="submit"]').click();

            const sent_IQs = _converse.api.connection.get().IQ_stanzas;
            const sent_stanza = await u.waitUntil(() =>
                sent_IQs.filter((iq) => sizzle(`iq[type="set"] query[xmlns="${Strophe.NS.ROSTER}"]`, iq).length).pop(),
            );
            expect(sent_stanza).toEqualStanza(stx`
            <iq id="${sent_stanza.getAttribute('id')}" type="set" xmlns="jabber:client">
                <query xmlns="jabber:iq:roster">
                    <item jid="juliet@montague.lit" name="Juliet"/>
                </query>
            </iq>`);
        }),
    );
});
