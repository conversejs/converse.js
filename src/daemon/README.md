# @converse/daemon

A long-lived process that holds one XMPP session, using `@converse/headless`, and
shares it with local clients over a unix socket.

## One session, multiple clients

Keeping one session open matters because XMPP assumes one. A tool that logged in
on every call would make your presence flap, miss messages that arrive between
calls, and spend seconds on each login. The daemon stays connected instead, so
reads and sends are quick, and messages reach a client as they arrive.

The daemon itself has no user interface. Clients talk to it over its socket:

- `converse`, a short-lived command line client which can be
  driven by a script, an AI agent through a shell, or used by hand.
- A planned Ink-based terminal UI, for you to use directly.

## Events

`events.subscribe` streams what the session receives. Its `type` is one of:

- `message`, the default: each message, as it arrives or is sent.
- `draft`: a draft was queued, sent or rejected. For clients that may list drafts.
- `presence`: a contact's availability changed. What the server reports when the
  daemon connects was there already, and isn't a change.
- `request`: someone asked to see your presence, and wasn't answered yet. In
  `bot` mode the daemon declines strangers by itself, without an event.
- `invitation`: someone invited you to a room, directly (XEP-0249) or through the
  room (XEP-0045).

`from` filters every type by sender. The last three types take no other filter,
and subscribing to them accepts or declines nothing. The `note` of a request and
the `reason` of an invitation may be a stranger's text, so restricted clients
get the event without it.

## Access for AI agents

The daemon has a configurable access policy, so you can allow an AI agent to
read and send messages on your behalf.

Every send from a restricted client, such as an AI agent, is checked against the
policy and recorded in an audit log. Depending on the operating mode, it is sent
directly, queued as a draft for you to send or drop, or refused.

Setup, configuration, the operating modes and the policy are documented at
https://conversejs.org/docs/daemon/setup/
