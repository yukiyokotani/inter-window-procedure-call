# Changelog

## 0.3.0

A ground-up rewrite. The concept is unchanged (type-safe RPC between browser
windows); the API, the wire format and the guarantees are new, and there is
**no backward compatibility with 0.2 and earlier**. See "Migrating from 0.2" in the README.

### Added

- Contracts: `defineContract` / `implement`, with schemas from any
  [Standard Schema](https://standardschema.dev) library (zod, valibot,
  ArkType). The receiver validates params, the caller validates results.
- `createIwpc(window, { serve })` with `open`, `attach`, `connect`, `parent`
  and `bus`. Peers are typed from the other window's contract
  (`peer.call.x()`, `peer.notify.x()`).
- JSON-RPC 2.0 on the wire.
- Two connection modes behind one API: a window handshake ending in a dedicated
  `MessageChannel` (default), and `noopener` windows over a per-session
  `BroadcastChannel`. Custom transports through `connect(transport, …)`.
- Aborting a call, or its timeout, cancels the remote handler (`$/cancel`,
  `ctx.signal`).
- Reload tolerance: the same `Peer` object reconnects to a reloaded window.
  Calls pending at the reload reject with `IwpcConnectionLostError`.
- Optional `$/ping` heartbeat, `handshakeTimeout`, `onProtocolError`.
- Errors: `IwpcConnectionLostError`, `IwpcInvalidParamsError`,
  `IwpcInvalidResultError`, `IwpcMethodNotFoundError`, `IwpcTransportError`,
  `IwpcProtocolError` (and the 0.2 classes `IwpcTimeoutError`,
  `IwpcAbortError`, `IwpcRemoteError`, `IwpcDisposedError`,
  `IwpcHandshakeError`).
- `@silurus/iwpc/react`: `useIwpc`, `useParent`, `usePeerState`, `useBus`,
  `useBusListener` (React 18 and 19, StrictMode and SSR safe).
- `@silurus/iwpc/vue`: `useIwpc`, `useParent`, `usePeerState`, `useBus`,
  `useBusListener` as composables returning refs (Vue 3.3 and later, SSR
  safe). `vue` is an optional peer dependency.
- `@silurus/iwpc/solid`: `createWindowIwpc`, `createParent`,
  `createPeerState`, `createBus`, `createBusListener` as primitives returning
  accessors (Solid 1.9 and 2). `solid-js` is an optional peer dependency.
- `@silurus/iwpc/svelte`: `iwpcStore`, `parentStore`, `peerStateStore`,
  `busStore` and `onBus`, as stores of `svelte/store` (Svelte 4 and 5; a
  resource lives while its store has a subscriber). `svelte` is an optional
  peer dependency.
- `@silurus/iwpc/angular`: `injectIwpc`, `injectParent`, `injectPeerState`,
  `injectBus`, `injectBusListener` as functions for an injection context
  returning signals (Angular 20 and later; no decorators, so no Angular
  compiler is needed to build the package). `@angular/core` is an optional
  peer dependency.
- `@silurus/iwpc/testing`: `createMemoryTransportPair`.
- The window tree (#73). Windows opened (`open()`) or attached (`attach()`)
  are children of the window that opened them: `iwpc.windowId`, `path`,
  `children`, `onChildrenChange` and `tree()` describe it. A child's
  `lifetime` is `'bound'` (the default for `open()`: it closes when its
  parent's page ends for good, and on its reload unless
  `onParentReload: 'keep'`, which lets the next page `iwpc.adopt()` it) or
  `'detached'` (the default for `attach()`: it becomes a root).
  `peer.closeWindow()` and `iwpc.closeWindow()` close a window and its bound
  descendants after asking each (`onCloseRequest`, `iwpc.addCloseGuard`),
  or at once with `force`; `open()` and `attach()` reject with
  `IwpcClosingError` during a close request. On the same origin a page's
  end is noticed through a Web Lock it holds, also when its goodbye is
  lost. The state machine is checked against `spec/tree/WindowTree.tla`.
- Tree functions in every binding: `useChildren`, `useWindowTree`,
  `useCloseGuard` (React, Vue), `createChildren`, `createWindowTree`,
  `createCloseGuard` (Solid), `childrenStore`, `windowTreeStore`,
  `closeGuardStore` (Svelte), `injectChildren`, `injectWindowTree`,
  `injectCloseGuard` (Angular). Each takes any object with the methods it
  uses. The window tree is asked one question at a time, is `undefined`
  again once nothing subscribes, and reports a rejected `tree()` to
  `onError`. `interval` and `timeout` must be positive (`RangeError`).
  Its options may be a ref, accessor or signal (Vue, Solid, Angular).
- A page takes its window's id and parent back only when it is that
  window's next page; where Web Locks exist, a duplicated tab, a popup with
  a copy of its opener's storage or a cloned frame is a new window
  (`docs/DESIGN.md`, "Window identity").
- Contract types that work in generic code (`Peer<C>` for a constrained `C`,
  `Implementation<C>` widening to `Implementation<ContractDefinition>`), and
  contracts that cannot work at run time are rejected up front: hand-written
  contracts (only `defineContract` makes one), `any` / function `params`, and
  the method names `__proto__`, `then`, `toString`, `valueOf`, `toJSON`
  (the language calls them without being asked, so `String(peer.call)` or
  `JSON.stringify` would send a request) and numbers. `params` schemas for
  `Date`, `Map`, `Set` and other non-plain objects do not compile, and
  scalar params are refused with a `TypeError` before sending. `implement`
  rejects extra
  handlers at compile time, and notification handlers may return a value.
- The window tree: an application's windows form a tree. `open()` children
  are bound to their parent's lifetime by default (`lifetime`), `attach()`
  children are detached; `onParentReload: 'close' | 'keep'` with
  `keptWindows` and `adopt()` for the next page; `closeWindow()` on a child's
  peer asks the child's bound subtree first (`onCloseRequest`,
  `addCloseGuard`, `closeRequestTimeout`), or forces it; `children`,
  `onChildrenChange`, `path`, `tree()`. `peer.close()` on either side
  releases the edge: the child becomes a root and no window closes, and
  `dispose()` with the page alive does the same for every edge. A session
  that drops between two live pages (a hang past the heartbeat timeout) is
  not a page end: the edge resumes when the session comes back, and each
  side gives up after `adoptTimeout`. The rules are specified in TLA+
  (`spec/tree/WindowTree.tla`) and the state machine is explored against the
  model.
- The React hooks accept inline contracts, options and listeners (no
  `useMemo` needed): `useParent` reads its options once per `iwpc`, `useBus`
  is keyed on `iwpc` and `name`, `usePeerState` subscribes once per peer.
- The connection and call lifecycles are specified in TLA+ and model-checked;
  the implementation's state machine is tested against the model state for
  state.
- The back/forward cache: a page restored from it (`pageshow` with
  `persisted`) reconnects; `pagehide` with `persisted` suspends the
  instance's peers and buses instead of disposing them.
- `attach(frame, { sandboxed: true })` for sandboxed iframes with an opaque
  origin (an explicit opt-in; see the README's security notes).
- `parent()` connects anew once its previous connection failed or closed
  (for instance after the parent page reloaded).
- A request delivered twice runs its handler once (the callee remembers the
  last 1024 request ids of a session).
- `open()` and `attach()` refuse a window that already has a live peer of the
  same instance.
- A handler that returns nothing answers `result: null`, so `void` calls
  work over JSON-encoding transports; a `void` result schema reads it back as
  `undefined`.
- One live tab per `noopener` child: a duplicated child tab's `parent()`
  rejects with `IwpcHandshakeError` instead of taking the session from the
  original back and forth (Web Locks; not enforced without them).
- Works on plain-http pages (no secure context): ids fall back to
  `crypto.getRandomValues` where `crypto.randomUUID` is missing.
- Every call ends by its deadline or when its peer closes, also while its
  result is being validated by a slow schema.
- `open()` checks its origin and signal before it opens a window, and reports
  every failure through its promise.
- A custom transport whose `close()` throws no longer leaves its peer
  `connected`: the peer closes and the error is rethrown asynchronously.
- A `remote`, bus contract or `serve` that did not come from
  `defineContract` / `implement` (JavaScript, or a cast) is checked at run
  time: the entry point fails with a `TypeError` before anything starts.
- A heartbeat timeout tells the other side (`$/bye` with `suspended: true`),
  so a heartbeat on one side only no longer leaves the other side
  `connected` to a peer that waits for it (#35).
- A child that is reconnecting no longer closes when its handshake timeout
  fires: it starts a new attempt and finds a parent that was unresponsive
  for a while (#37). The first connection still fails after
  `handshakeTimeout`.
- The heartbeat no longer ends a healthy session in a page whose timers are
  throttled (a hidden tab) or were blocked: the timeout counts only once a
  ping has gone unanswered for `timeout - interval`, and a late timeout reads
  the answers queued behind it first (#36).
- The model covers parent reloads, the back/forward cache, duplicated
  requests and pinned (sandboxed) parents; the bus and several children per
  parent are checked by exhaustive and differential tests.

### Removed

- `IwpcWindow`, `IwpcWindowAgent`, `useIwpcWindow`, `useIwpcReady`,
  `register` / `invoke` / `broadcast`, window ids, the `postMessage` /
  `broadcastChannel` `transport` option, `debug`, and the `nanoid`
  dependency. `IwpcProcedureNotFoundError` is now `IwpcMethodNotFoundError`.

## 0.2.0 and earlier

The first line (`new IwpcWindow(window)`, `register` / `invoke`). See the git
history.
