---
title: Writing a Plugin
description: Guide to developing Converse plugins using the pluggable.js architecture.
---

## Introduction

Converse has a plugin architecture based on [pluggable.js](https://github.com/jcbrand/pluggable.js/)
and is itself composed of plugins.

Plugins live in the `src/plugins/` directory (for UI plugins) and
`src/headless/plugins/` directory (for headless/core plugins).

The plugin architecture lets you add new features or modify existing functionality in a
modular, self-contained way, without having to change other files.

To understand how the plugin architecture works more deeply, read the
[pluggable.js documentation](https://jcbrand.github.io/pluggable.js/)
and to understand its inner workings, refer to the [annotated source code](https://jcbrand.github.io/pluggable.js/docs/pluggable.html).

## Why write a plugin?

Writing a plugin is the recommended way to customize or add new features to Converse.

The main benefit of plugins is **isolation of concerns**.
From this benefit flows various secondary advantages:

- **Smaller production builds** — exclude unused plugins to reduce bundle size
- **Easier upgrades** — avoid touching Converse's internals, making updates smoother
- **Proprietary modifications** — the Mozilla Public License version 2 doesn't require you to open source your plugin files

:::caution
The licensing exception for proprietary plugins doesn't apply if you use libsignal for
OMEMO encryption, because libsignal's license is GPLv3 (which applies to the entire app).
:::

Each plugin lives in its own file, and Converse's plugin architecture,
[pluggable.js](https://github.com/jcbrand/pluggable.js/), lets you "hook in" to the core code and other plugins.

Plugins enable you to extend and override existing objects, functions, models, and views.
You can also create entirely new models and views.

:::note[Try it out in JSFiddle]
Because Converse itself consists only of JavaScript, HTML, and CSS (with no backend
code required), it runs fine in JSFiddle.

Here's a Fiddle with a Converse plugin that calls `alert` once it gets
initialized and also when a chat message gets rendered: https://jsfiddle.net/4drfaok0/15/
:::

## Registering a plugin

Plugins need to be registered (and whitelisted) before they can be loaded and
initialized.

You register a Converse plugin by calling `converse.plugins.add`.

The plugin itself is a JavaScript object which usually has at least an
`initialize` method. This method gets called at the end of
`converse.initialize()`, the top-level method that websites call
to configure and initialize Converse.

Here's a basic example:

```javascript
converse.plugins.add('myplugin', {

    initialize () {
        // This method gets called once converse.initialize has been called
        // and the plugin itself has been loaded.

        // Inside this method, you have access to the closured
        // _converse object as an attribute on "this".
        // E.g. this._converse
    },
});
```

:::caution[Order matters!]
It's important that `converse.plugins.add` is called **before**
`converse.initialize`. Otherwise the plugin will never get
registered or called.
:::

## Whitelisting plugins

As of Converse 3.0.0 and higher, plugins need to be whitelisted before they
can be used. This is a security measure because plugins have access to a powerful API.
For example, they can read all messages and send messages on the user's behalf.

To avoid malicious plugins being registered (e.g., by malware-infected
advertising networks), we require whitelisting.

To whitelist a plugin, specify [`whitelisted_plugins`](/docs/configuration/#whitelisted_plugins) when
you call `converse.initialize`:

```javascript
converse.initialize({
    whitelisted_plugins: ['myplugin'],
    // ... other settings
});
```

If you're adding a "core" plugin (one that will be included in the default, open-source
version of Converse), you'll instead whitelist it by adding its name to the `core_plugins` array in
[src/headless/core.js](https://github.com/conversejs/converse.js/blob/master/src/headless/core.js)
or the `WHITELISTED_PLUGINS` array in [src/converse.js](https://github.com/conversejs/converse.js/blob/master/src/converse.js).

Where you add it depends on whether your plugin is part of the headless build
(meaning it doesn't contain any view/UI code) or not.

## Security and access to the inner workings

The globally available `converse` object, which exposes API methods like
`initialize` and `plugins.add`, is a wrapper that encloses and protects
a sensitive inner object named `_converse` (note the underscore prefix).

This inner `_converse` object contains all the models and views,
as well as various other attributes and functions.

Within a plugin, you have access to this internal
["closured"](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Closures)
`_converse` object, which is normally not exposed in the global variable scope.

The inner `_converse` object is kept private to safely hide and
encapsulate sensitive information and methods that shouldn't be exposed
to any third-party scripts running on the same page.

### Accessing third-party libraries

Inside your plugin, you can access third-party libraries (such as dayjs) via the `converse.env` object:

```javascript
const { Promise, Strophe, dayjs, sizzle, $build, $iq, $msg, $pres } = converse.env;
```

These dependencies are closured so they don't pollute the global
namespace, that's why you need to access them this way inside your plugin.

## Plugin dependencies

When you register event or promise handlers in your plugin for
events/promises that fire in other plugins, you want those plugins to have
been loaded before your plugin gets loaded.

To handle this, use the `dependencies` array attribute.
This lets you specify which plugins need to be loaded before yours:

```javascript
converse.plugins.add('myplugin', {

    dependencies: ['converse-muc', 'converse-chatview'],

    initialize () {
        // Now you can safely use features from converse-muc and converse-chatview
    },
});
```

In some cases, you might want to depend on another plugin if it's available,
but not require it.

If the [`strict_plugin_dependencies`](/docs/configuration/#strict_plugin_dependencies) setting is set to `false` (which is
the default), then no error will be raised if a dependency plugin is not found.

## Extending Converse's configuration settings

Converse comes with various [configuration settings](/docs/configuration/) that can be used to
modify its functionality and behavior.

All configuration settings have default values which can be overridden when
`converse.initialize` gets called.

Plugins often need their own additional configuration settings. You can add
these with the `api.settings.extend` method:

```javascript
converse.plugins.add('myplugin', {

    initialize () {
        const { api } = this._converse;

        api.settings.extend({
            'my_custom_setting': 'default_value',
            'another_setting': true,
        });

        // Later, read the setting:
        const value = api.settings.get('my_custom_setting');
    },
});
```

### Declaring which values a setting accepts

Pass a schema for a setting in the `schemas` option. If `converse.initialize` is
given an invalid value, it rejects with an error that names every invalid setting,
and Converse doesn't start. `api.settings.set` throws, and changes nothing. The
default that you give a setting has to be valid too.

```javascript
const { anyOf, boolean, listOf, number, string } = converse.env.schemas;

api.settings.extend(
    {
        'show_previews': true,
        'preview_delay': 0,
    },
    {
        schemas: {
            'show_previews': anyOf([boolean, listOf(string)]),
            'preview_delay': number({ min: 0 }),
        },
    },
);
```

These helpers are available on `converse.env.schemas`, and as the `schemas`
export of `@converse/headless`:

| Helper            | Accepts                                                                |
| ----------------- | ---------------------------------------------------------------------- |
| `boolean`         | `true` and `false`                                                     |
| `string`          | Any string that isn't empty                                            |
| `number()`        | Any number, or with `number({ min: 0 })` only those from `min` up      |
| `oneOf(values)`   | One of the values in the list                                          |
| `listOf(schema)`  | A list whose items all match, for example `listOf(oneOf(['a', 'b']))`  |
| `anyOf(schemas)`  | Whatever at least one of the schemas accepts                           |
| `coerce(fn)`      | Everything, and replaces the value with the result of `fn(value)`      |

They follow the [Standard Schema](https://standardschema.dev) interface, so you can
also pass a schema from a library such as Zod or Valibot. Async schemas aren't supported.

A setting that is also listed in `deep_merge` is checked as a whole, after merging. Its
schema must accept its own output unchanged, since it runs again on every
`api.settings.set`, and `api.settings.validate` (see below) expects the complete value.

To let another plugin's setting accept more values, use the `widen` option. That
setting must already have a schema, so list the plugin it belongs to in your
plugin's `dependencies`:

```javascript
api.settings.extend({}, { widen: { 'theme': oneOf(['ocean']) } });
```

Values passed to `converse.initialize` are checked once all plugins are initialized,
so they can be ones that your plugin adds. `api.settings.set` checks right away: a
plugin that uses it to set such a value has to depend on the plugin that adds it.

To check a value yourself, such as one that a user entered, call
`api.settings.validate`. It returns the `value` to use, or the `issues` that make
it invalid, and doesn't set or log anything. A setting without a schema has no
valid values.

```javascript
const { value, issues } = api.settings.validate('preview_delay', -1);
if (issues) {
    alert(issues.map((issue) => issue.message).join(', '));
}
```

## Exposing promises

Converse has a `waitUntil` API method that allows you to wait for various promises
to resolve before executing code.

You can add new promises for your plugin by calling `api.promises.add`:

```javascript
api.promises.add('myPluginReady');
```

Your plugin is then responsible for resolving these promises. You do this by calling
`api.trigger`, which both resolves the promise and emits an event with the same name:

```javascript
api.trigger('myPluginReady');
```

## Dealing with asynchronicity

Due to the asynchronous nature of XMPP, many subroutines in Converse execute
at different times and not necessarily in the same order.

When you want to execute code in a plugin, you often need to make sure that
the supporting data structures your code relies on have been created and populated.

There are two ways to wait for the right time before executing your code:

1. **Listen for events**
2. **Wait for promises to resolve**

### Example: Waiting for connection

If you want to query the message archive between you and a friend, you might call:

```javascript
api.archive.query({ 'with': 'friend@example.org' });
```

However, calling this immediately in your plugin's `initialize` method won't work
because the user isn't logged in yet.

Instead, listen for the `connected` event first:

```javascript
converse.plugins.add('myplugin', {

    initialize () {
        const { api } = this._converse;

        api.listen.on('connected', () => {
            api.archive.query({ 'with': 'friend@example.org' });
        });
    }
});
```

### Example: Waiting for multiple conditions

Sometimes you need to wait for multiple things to be ready. Use `Promise.all` with `api.waitUntil`:

```javascript
converse.plugins.add('myplugin', {

    initialize () {
        const { api } = this._converse;

        Promise.all([
            api.waitUntil('chatBoxesFetched'),
            api.waitUntil('roomsPanelRendered')
        ]).then(() => {
            // Both conditions are now met — safe to proceed
            this.initMyFeature();
        });
    }
});
```

### Example: Responding to events

You can also listen for specific events to trigger your code:

```javascript
api.listen.on('chatBoxOpened', (view) => {
    // A chat box was just opened — add your custom button or behavior
    console.log('Chat opened with:', view.model.get('jid'));
});
```

Finding the right promises and events to listen to can be challenging.
If you need new events or promises,
[please open an issue or make a pull request on GitHub](https://github.com/conversejs/converse.js).

## Hooks

Converse has the concept of `hooks` — special events that let you modify behavior at runtime.

A hook differs from a regular event in two important ways:

1. **Converse waits** for all handlers of a hook to finish before continuing
2. **Handlers can modify the payload** and return updated data

These properties make it possible for plugins to intercept and update data
without resorting to overrides.

### How hooks work

A hook is triggered like this:

```javascript
async function hookTriggerExample () {
    const payload = { foo: 'bar' };
    const updated_payload = await api.hook('hookName', this, payload);
    return updated_payload;
}
```

In a plugin, you register a listener for this hook:

```javascript
api.listen.on('hookName', (context, payload) => {
    // Add to the payload and return it
    return { ...payload, 'baz': 'buzz' };
});
```

The `context` parameter is usually the `this` of the function that triggered the hook
(or sometimes a `Model` instance).

The `payload` parameter is the data passed when the hook was triggered.

After all handlers run, the `updated_payload` returned from the hook trigger looks like:

```javascript
{ foo: 'bar', baz: 'buzz' }
```

Your plugin added data to the payload without any coupling between the code!

### Real-world example

A good example is the
[getMessageActionButtons](https://github.com/conversejs/converse.js/blob/0ce522f270657d14eac5c7cf4f80b8afe320891d/src/shared/chat/message-actions.js#L459)
hook, which lets you add, modify, or remove the action buttons on chat messages.

The [Actions](https://github.com/conversejs/community-plugins/tree/master/packages/actions)
community plugin uses this hook to add extra actions like `like` or `dislike` to messages.

## Credential sources

A plugin can log the user in without the login form, for example with a token that your
website issues to a user who is logged into it. Converse asks for credentials through the
`beforeAttemptNonPreboundSession` hook. Its payload holds the `credentials` passed to
`api.user.login()`, if any. Supply yours if there are none yet:

```javascript
api.listen.on('beforeAttemptNonPreboundSession', async (context, payload) => {
    if (payload.credentials) return payload;

    try {
        // Your endpoint, returning for example {"jid": "me@example.com", "password": "token"}
        const response = await fetch('/xmpp-credentials');
        if (!response.ok) return payload;

        const { jid, password } = await response.json();
        return { ...payload, credentials: { jid, password, renewable: true } };
    } catch (e) {
        return payload;
    }
});
```

This replaces the `credentials_url` setting, which was removed in Converse 15.

If your source can't supply credentials, return the payload unchanged, and Converse
carries on with its other sources. Retrying a request that failed is up to your
plugin.

Set `renewable` on the credentials if they can be replaced when the server rejects them, for
example an expired token. Converse then logs in again, which asks your listener anew,
rather than ending the session.

Sources are asked in this order: credentials passed to `api.user.login()` (which include
the `password` setting), then listeners registered by plugins, in the order the plugins
were initialized. If none supplies credentials,
Converse uses a password from an earlier attempt, then stored SCRAM keys. If it still has
none, it asks the `fallbackLoginCredentials` hook, which has the same payload. That hook
is for sources of last resort, such as the browser's credential store
(the `converse-browser-credentials` plugin).

When Converse starts on a device that remembers the session, it loads the session from
the cache before connecting, but only if the account can log in again without the user
(see [auto_reconnect](/docs/configuration/#auto_reconnect)). It asks through the
`unattendedLogin` hook. The payload holds the remembered account's bare `jid`, whether
the start-up `named` that account, and `can_log_in`, which is `true` if Converse already
holds credentials for it. Set `can_log_in` if your source can log the account in without
the user, optionally with the `credentials` to use. Set `veto` if the session must not be
resumed, whoever else can log it in. Only ever set these flags, never clear them:

```javascript
api.listen.on('unattendedLogin', (context, payload) => {
    return canLogInWithoutUser(payload.jid) ? { ...payload, can_log_in: true } : payload;
});
```

If no source vouches for the account, Converse asks the `fallbackLoginCredentials` hook
here too, with `unattended` set and the remembered account's bare `jid` in the payload. A
listener may then only supply credentials for that account, and must not ask the user.

If your website decides which account logs in, as in the example above, it may hand over
another account than the remembered one. Unless the start-up `named` the account, set
`veto` so that the other account's cache isn't shown in the meantime.

Once a session has logged in, it stays with its account: credentials for another account
end the session rather than switch it.

## Composer panels

A composer panel is anything shown directly above the message form of a one-to-one chat or
groupchat, such as the reply preview. Add one through the `getComposerPanels` hook. Its
handler receives the composer panels container and the list of panels so far, and returns
the list:

```javascript
import { _converse, api } from '@converse/headless';
import { html } from 'lit';

api.listen.on('getComposerPanels', (container, panels) => {
    panels.push({
        name: 'my-panel',
        order: 250,
        template: html`<my-panel .model=${container.model}></my-panel>`,
    });
    return panels;
});
```

The container sorts panels by `order`, smallest at the top. The built-in panels use these
values, so leave gaps to fit between them:

| Panel             | Order | Shown in                  |
| ----------------- | ----- | ------------------------- |
| Off-hours warning | 100   | One-to-one chats only     |
| Voice recorder    | 200   | One-to-one and groupchats |
| Reply preview     | 300   | One-to-one and groupchats |

The voice recorder is only there when the [voice messages](/docs/voice-messages/) plugin is
loaded.

Panels with the same `order` keep the order their handlers ran in. A panel without a
numeric `order` goes below the built-in ones.

A handler must return the list. Each handler receives what the previous one returned, so
one that throws, or forgets to return the list, breaks the chain: the container then logs
an error and shows no panels at all.

The container runs the hook once, when it initializes. A handler may leave its panel out
of chats it never applies to, as the off-hours warning does in groupchats. Anything that
changes while the chat is open, the panel decides for itself. The usual way is a custom
element bound to the chat model, which renders nothing while it is inactive, so that it
takes up no space.

In a groupchat the container is rendered only when the user can post messages.

### The panel frame

Every panel should be drawn with the shared frame, which gives it the same background,
border and padding as the built-in panels, and a close button in the top-right corner when
it has a close action. The frame brings its own styles, so it looks the same wherever a
plugin renders it. Get the frame from `_converse.exports.tplComposerPanel`:

```javascript
import { _converse } from '@converse/headless';
import { html } from 'lit';

const { tplComposerPanel } = _converse.exports;

tplComposerPanel({
    kind: 'context', // or 'warning', or 'tool'
    content: html`<span>Replying to someone</span>`,
    close: { label: 'Cancel reply', handler: (ev) => cancelReply() },
});
```

The `kind` sets the colour of the left border: `context` for something about the draft,
`warning` for something to notice, and `tool` for a control, which takes the chat's colour
(or the groupchat's). The `close` action is run by the close button, and also by Escape
when focus is inside the panel. After a close from the keyboard, focus returns to the
message field; a click or tap leaves it where it is. The `label` is
the close button's accessible name, so make it say what closing does.

## Attachment menu

The paperclip in a chat's toolbar is the attachment button. It opens the attachment menu,
which lists everything the user can attach in that chat: a file, an image, their location
and, when the [voice messages](/docs/voice-messages/) plugin is loaded, a voice message.
Add an entry through the `getAttachmentMenuItems` hook. Its handler receives the menu
element, which exposes the chat `model`, and the list of items so far, and returns the list:

```javascript
import { api } from '@converse/headless';
import { __ } from 'i18n';

api.listen.on('getAttachmentMenuItems', (menu, items) => {
    items.push({
        name: 'contact',
        order: 500,
        icon: 'fa-user',
        label: __('Share a contact'),
        handler: () => shareContact(menu.model),
    });
    return items;
});
```

Each item has:

- `name`: a stable identifier, such as `contact`.
- `order`: a number. The menu sorts items smallest first. An item without a numeric order
  goes last.
- `icon`: the icon class to draw, such as `fa-user`.
- `label`: the translated text shown next to the icon.
- `handler`: called when the item is picked. The menu closes before it runs.

The built-in items use these values, so leave gaps to fit between them:

| Item          | Order | Listed when                                                   |
| ------------- | ----- | ------------------------------------------------------------- |
| File          | 100   | The server offers HTTP File Upload                            |
| Image         | 200   | The server offers HTTP File Upload                            |
| Location      | 300   | The `location` key of `visible_toolbar_buttons` is on         |
| Voice message | 400   | The voice messages plugin is loaded and the browser can record |

The menu draws a plugin's item like the built-in ones, in one-to-one chats, groupchats and
the occupant sidebar's private message composer alike. A handler may leave its item out of
chats where it makes no sense, and it may `await` a disco query, so that an item is only
listed once the server feature it needs is confirmed. The menu runs the hook once, when it
initializes, and there is no paperclip at all while it has no items.

A handler must return the list. Each handler receives what the previous one returned, so
one that throws, or forgets to return the list, breaks the chain: the menu then logs an
error and shows nothing.

To send files, call the menu's `pickFiles` method from your handler. It opens the browser's
file picker and sends what the user chooses through the chat's own file-sending path, so
OMEMO encryption, size limits and the upload progress message all apply. Pass `accept` to
limit the picker, for example `menu.pickFiles({ accept: 'video/*' })`.

Buttons that are not attachments, such as the call button and the OMEMO lock, are still
added to the toolbar through the `getToolbarButtons` hook.

## Overriding templates

Converse uses [Lit](https://lit.dev/) templates, which are imported as separate files.

You can configure your module bundler (e.g., Webpack or Rspack) to load a different file
when a template is imported, allowing you to substitute your own custom templates.

With Webpack/Rspack, specify an `alias` for the template you want to override:

```javascript
// In your webpack/rspack config
resolve: {
    extensions: ['.js'],
    modules: [
        path.join(__dirname, 'node_modules'),
        path.join(__dirname, 'node_modules/converse.js/src')
    ],
    alias: {
        'plugins/profile/templates/profile.js$': path.resolve(__dirname, 'templates/custom-profile.js')
    }
}
```

This overrides the template at `plugins/profile/templates/profile.js`
with your own template at `templates/custom-profile.js`.

## Overriding custom elements

Converse defines many custom elements derived from the `CustomElement` class
and declared using `api.elements.define`.

You can redefine any custom element by calling `api.elements.define` again in your plugin's `initialize` method.
To extend an existing element, get its class from `api.elements.registry`:

```javascript
converse.plugins.add('myplugin', {

    initialize () {
        const { api } = this._converse;
        const { html } = converse.env;

        const Message = api.elements.registry['converse-chat-message'];

        class MyMessage extends Message {
            render () {
                return html`<div class="my-wrapper">MyPlugin was here! ${super.render()}</div>`;
            }
        }

        api.elements.define('converse-chat-message', MyMessage);
    },
});
```

## A complete example plugin

Here's a documented example of a plugin that demonstrates several concepts:

```javascript
import { converse } from '@converse/headless';

// Access third-party libraries from converse.env
const { Strophe, dayjs, html } = converse.env;

converse.plugins.add('myplugin', {

    // Plugins that must be loaded before this one
    dependencies: [],

    initialize () {
        // Access the internal _converse object and api
        const { _converse, api } = this;

        api.log.info('The "myplugin" plugin is being initialized');

        // Add custom configuration settings
        api.settings.extend({
            'my_plugin_greeting': 'Hello from MyPlugin!'
        });

        // Read a setting
        const greeting = api.settings.get('my_plugin_greeting');
        console.log(greeting);

        // Listen for events
        api.listen.on('connected', () => {
            api.log.info('User connected — MyPlugin is ready!');
        });

        // Use a hook to add a custom toolbar button
        api.listen.on('getToolbarButtons', (toolbar_el, buttons) => {
            buttons.push(html`
                <button class="my-button" @click=${() => alert('Hello from MyPlugin!')}>
                    <converse-icon class="fa fa-star" size="1em"></converse-icon>
                </button>
            `);
            return buttons;
        });
    }
});
```

To use this plugin, make sure to whitelist it when initializing Converse:

```javascript
converse.initialize({
    whitelisted_plugins: ['myplugin'],
    // ... other settings
});
```

That's it! You now have the foundation to build your own Converse plugins.
If you have questions or need help, feel free to join the chat at
[discuss@conference.conversejs.org](xmpp:discuss@conference.conversejs.org?join).
