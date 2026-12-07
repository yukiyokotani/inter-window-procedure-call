There are three ways to connect two windows. The child-side code is the same in all of them.

<!-- example: modes.ts -->

| Mode             | Parent calls                                     | Child calls                                     | Notes                                                                                                                                                   |
| ---------------- | ------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Window (default) | `iwpc.open(url, …)` or `iwpc.attach(win, …)`     | `iwpc.parent(…)`                                | The handshake goes through `window.postMessage`; the session then runs on a dedicated `MessagePort`. Works across origins if you name the origin.       |
| `noopener`       | `iwpc.open(url, { noopener: true, … })`          | `iwpc.parent(…)`                                | Neither window has a reference to the other, so they meet on a `BroadcastChannel`. Same origin only.                                                    |
| Custom transport | `iwpc.connect(transport, { role: 'parent', … })` | `iwpc.connect(transport, { role: 'child', … })` | One transport carries one session. When the transport closes, or the session ends for another reason, the peer closes. It never reports `reconnecting`. |

The child always starts the handshake, because only the child knows when its page is ready. `iwpc.parent()` picks `window.opener`, otherwise `window.parent`, and only in a window that has neither, the `noopener` channel named in the URL.

## Window mode {#window}

1. The parent calls `window.open(url)`, or attaches to a window or iframe it already has.
2. The child page loads, creates its instance and calls `iwpc.parent()`.
3. The child posts `$/connect` to its opener or parent frame with `postMessage`.
4. The parent accepts it only if it comes from the window it opened or attached, and from the allowed origin.
5. The parent answers and transfers one end of a new `MessageChannel`.
6. The child confirms with `$/ready` on that port. The child is connected when it takes the port; the parent is connected, and `open()` or `attach()` resolves, when `$/ready` arrives.
7. Every later message uses that port.

The answer in step 5 goes to whatever page the child window shows when it arrives, which may be a page the window navigated to in the meantime. The port is therefore tied to the page that asked. Each child page makes a random secret and sends it with its `$/connect`, to the parent's origin only, and its first message on the port repeats that secret. Until then the parent's end of the port delivers nothing and sends nothing, and it closes the port if anything else arrives first or nothing arrives within 10 s.

`open()` calls `window.open` synchronously. Call it from a user gesture, or the browser blocks the popup and the promise rejects with `IwpcHandshakeError`.

`open()` and `attach()` refuse a window that already has a live peer of the same `createIwpc` instance (`IwpcHandshakeError`). Two peers on one window would both answer the child.

## noopener mode {#noopener}

A window opened with `noopener` is in a separate browsing context group and usually has its own event loop, so heavy work in one window does not stall the other. The price is that no window reference exists.

The parent puts a one-time connection id in the child's URL (the `__iwpc` parameter). The child's tab keeps the id in `sessionStorage`, so a later page of that tab whose URL has no parameter still finds its parent. Both sides open a `BroadcastChannel` named from it for the handshake, and each accepted connection gets a session channel of its own. This mode is same-origin only. One connection id serves one live tab: if the user duplicates the child tab, `parent()` in the duplicate rejects with `IwpcHandshakeError`. The mode is also not private from other same-origin scripts; see [Security notes](doc:security#noopener).

A child reaches only its own origin in this mode: `parent({ origin })` naming another origin rejects with a `TypeError`. A popup that has an opener and a page in a frame ignore `__iwpc` in their URL, so a link cannot move them off the window handshake and its origin check.

Without a window reference the parent cannot see the child window close. After a goodbye (sent on `pagehide`) or a lost heartbeat it waits, `reconnecting`, for the child page to come back. Each `noopener` child holds a Web Lock while it is open, and the parent closes its peer with reason `windowClosed` when that lock has been free for `handshakeTimeout`. Where Web Locks are not available (an insecure context), the parent waits until you close the peer.

## iframes {#iframes}

`iwpc.attach(frame.contentWindow, { remote, origin })` connects to a page in an iframe. For a cross-origin frame, pass the frame's exact origin. Inside the frame, the page calls `iwpc.parent({ remote, origin })` with the parent's origin.

### Sandboxed iframes {#sandboxed}

A frame with `sandbox` but without `allow-same-origin` has an opaque origin. `event.origin` is `'null'` for every page in it, and `postMessage` reaches it only with `targetOrigin: '*'`. Origins therefore cannot identify the page, and the mode is an explicit opt-in:

- The parent calls `attach(frame.contentWindow, { remote, sandboxed: true })`. It accepts `$/connect` only from that frame's window, with origin `'null'`.
- The parent serves only the first page that connects in the frame. If the frame navigates to another page, that page is ignored. When the first page leaves, the peer closes (reason `bye`).
- Inside the frame, `parent({ remote, origin: 'https://your-parent.example' })` must name the parent's origin.

What this trusts is the content of the frame. [Security notes](doc:security#sandboxed) has the details.

## Custom transports {#custom}

`iwpc.connect(transport, { remote, role })` runs the same protocol over any pipe. `messagePortTransport(port)` wraps a `MessagePort`; for anything else (a WebSocket, a worker, a test double) implement the `Transport` interface: `send`, `onMessage`, `onClose`, `close` and `closed`.

A peer over a custom transport has one session and cannot reconnect. When the transport closes, the peer closes. When the session ends for another reason (a goodbye, a heartbeat that went unanswered, the back/forward cache), the peer closes too and closes the transport.

- A transport that is already closed is refused with `IwpcHandshakeError`.
- `onClose` must also call a listener that is added after the transport closed, once and asynchronously.
- A transport that encodes JSON works as long as your params and results are JSON values (no `Date`, no `Map`, no nested `undefined`).

## When connecting fails {#failures}

`open`, `attach`, `connect` and `parent` resolve with the `Peer` once it is connected. They reject with:

| Error                | When                                                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `IwpcHandshakeError` | The peer did not connect within `handshakeTimeout` (default 10 s), the popup was blocked, or the window closed first. |
| `IwpcAbortError`     | The `signal` passed to the call aborted.                                                                              |
| `IwpcDisposedError`  | `dispose()` was called on the instance.                                                                               |
