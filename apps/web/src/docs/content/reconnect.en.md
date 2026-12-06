The `Peer` you hold stays the same object when the other window reloads. This page describes what happens to it and to the calls in flight.

## When the child reloads {#child-reload}

- Calls that were pending reject with `IwpcConnectionLostError`.
- Handlers that were running for that child are aborted (`ctx.signal`).
- The new child page connects again, as the child always starts the handshake. It gets a new session and a new `MessagePort`.
- The parent's peer goes `connected` → `reconnecting` → `connected`. You do not reopen anything.

A child that is reconnecting keeps trying, with a new attempt every `handshakeTimeout`, until the parent answers, the parent page says goodbye, or you dispose it. A parent tab that was frozen or busy for a while is found again. Only the first connection gives up after `handshakeTimeout`.

Calls are not queued or replayed. A call made while the peer is `reconnecting` rejects at once with `IwpcConnectionLostError`.

<!-- example: reload.ts -->

## Peer states {#states}

| From                        | To             | When                                              |
| --------------------------- | -------------- | ------------------------------------------------- |
| `connecting`                | `connected`    | The handshake completed.                          |
| `connecting`                | `closed`       | The handshake timed out.                          |
| `connected`                 | `reconnecting` | The other window reloaded or said goodbye.        |
| `reconnecting`              | `connected`    | The other window is back.                         |
| `connected`, `reconnecting` | `closed`       | `close()`, `dispose()`, or the window was closed. |

`closed` is final. The listener's second argument is the close reason, one of `disposed`, `bye`, `handshakeTimeout`, `attemptsExhausted`, `windowClosed` and `transportClosed`.

## When a window closes {#closing}

All peers say goodbye on `pagehide`, and `iwpc.dispose()` closes every peer and bus of the instance.

A parent that holds a window reference (`open()` without `noopener`, or `attach()`) notices a closed window within 250 ms. In `noopener` mode there is no reference: the parent learns that the child is gone from the child's goodbye, from the heartbeat, or from call timeouts.

## The back/forward cache {#bfcache}

A page that the browser keeps in its back/forward cache (`pagehide` with `persisted`) is suspended, not disposed.

- Each connected peer tells the other side (`$/bye` with `suspended`) and ends its session. Its pending calls reject with `IwpcConnectionLostError` and its handlers are aborted, exactly as for a reload.
- A bus stops listening.
- When the page comes back (`pageshow` with `persisted`), a child reconnects on its own, a parent waits for its child to do so, and buses listen again. The instance and its `Peer` objects stay usable.

Nothing that happened while the page was in the cache is delivered afterwards. A peer over a custom transport (`connect()`) cannot come back: its one session ends and it closes.

## When the parent page goes away {#parent-reload}

A parent that reloads or navigates away says goodbye, and its children's peers close with reason `bye`. The new parent page is a different program with its own procedures and state, so it does not adopt the old connections.

To connect to the new page:

- The child calls `parent()` again once its peer has closed. It returns a new peer.
- The new parent page attaches the window again: an iframe it renders, or a popup it finds again with `open('', 'name')`.

`parent()` also connects anew after a failed handshake. While its connection is live it returns the same promise.
