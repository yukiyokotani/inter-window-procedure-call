What the library checks, what it does not, and what you have to decide yourself.

## Origins are exact {#origins}

- `open()` defaults to the origin of the URL it opens. `attach()` and `parent()` default to the window's own origin. For anything else pass `origin: 'https://other.example'`.
- The parent accepts a `$/connect` only if `event.source` is the window it opened or attached and `event.origin` matches.
- The child posts to its parent with that explicit `targetOrigin`.
- `'*'` and opaque (`'null'`) origins are refused with a `TypeError`. The one exception is the sandboxed mode below, which you have to ask for.

## Sandboxed iframes {#sandboxed}

A frame with `sandbox` but without `allow-same-origin` has an opaque origin: `event.origin` is `'null'` for every page in it, and `postMessage` reaches it only with `targetOrigin: '*'`.

`attach(frame.contentWindow, { remote, sandboxed: true })` therefore works differently:

- It accepts `$/connect` only from that frame's window (`event.source`), with origin `'null'`, and answers with `'*'`.
- It serves only the first page that connects in the frame. If the frame navigates to another page, that page is ignored. When the first page leaves, the peer closes (`bye`).
- Inside the frame, `parent({ remote, origin: 'https://your-parent.example' })` must name the parent's origin.

**What this trusts is the content of the frame.** No origin check can tell which page is in the frame, so the first page that loads there and connects gets the session.

- Load only content you trust with the procedures you serve to it.
- Keep the frame's own navigation in mind: links inside it, and the sandbox flags `allow-top-navigation*` and `allow-popups`.
- The session port is posted with `'*'` in answer to a `$/connect` that just came from the frame. If the frame navigates in the instant between the two, the port goes to the new page, but that page cannot use it. The session starts only once the page that asked proves a secret it sent with its `$/connect`, to the parent's origin alone, and the parent ignores any other page in the frame.
- A page outside the frame cannot connect, because it is not the frame's window.

## Window modes use a dedicated port {#window}

After the handshake, the session runs on a `MessagePort` that only the two windows hold. No other script can read the session or inject messages into it. A reload gets a new port.

## noopener mode is not private {#noopener}

The session runs on `BroadcastChannel`s, and every same-origin page can open a `BroadcastChannel` of any name.

- The channel names contain a random connection id and a per-session id. A page has to learn them before it can listen or inject messages. The connection id is in the child's URL as `__iwpc`, and in its tab's `sessionStorage`.
- Treat every same-origin script as able to take part, as with any same-origin storage.
- A popup that has an opener and a page in a frame ignore `__iwpc` in their URL, so a link cannot move them off the window handshake and its origin check.
- Do not use `noopener` mode for secrets that other same-origin scripts must not see.

The same holds for a [bus](doc:bus): every same-origin window can open it.

## What handlers may trust {#handlers}

- Handlers receive validated params only. Validation says the shape is right, not that the caller is allowed to ask; authorisation is up to you.
- Each peer runs at most `maxConcurrentHandlers` handlers at a time (an option of `createIwpc`, default 10,000). A request beyond that is answered at once with an error and its handler does not run; the caller gets an `IwpcRemoteError` named `TooManyRequests`.
- A handler's return value is not validated before it is sent. The caller validates the result.
- An error thrown by a handler reaches the caller as `IwpcRemoteError` with the error's `name` and `message`. Do not put secrets in error messages.

## Unexpected messages {#unexpected}

Messages on the shared channels that are not JSON-RPC objects are ignored. A malformed message from a peer never throws into your code; it is reported to `onProtocolError`.

## Not covered by the protocol model {#model}

The origin and `event.source` checks are tested, in unit tests and in real browsers, but they are not part of the TLA+ model. The model is about ordering and lifecycles, not about who may connect. See [Formal verification](doc:verification#not-proven).
