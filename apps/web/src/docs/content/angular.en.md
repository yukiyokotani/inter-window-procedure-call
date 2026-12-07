`@silurus/iwpc/angular` has eight functions for an injection context. They cover the same things as the other framework entry points: the instance, the parent connection, peer state, the bus and a bus listener, and from the window tree the children, the tree and a close guard. `@angular/core` is an optional peer dependency of the package, so there is nothing extra to install.

Inputs may be a value or a signal. Outputs are signals. Call the functions where `inject()` works: a field initializer or the constructor of a component, directive or service, or `runInInjectionContext`. Each one ends with the `DestroyRef` of that context.

## Functions {#api}

| Function                                                    | Returns                                                                                                                                                                                                       |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `injectIwpc(options?)`                                      | A signal of the window's `Iwpc`: `null` at injection and on the server, the instance after the next render, disposed on destroy.                                                                              |
| `injectParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each a signal. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.                                  |
| `injectPeerState(peer)`                                     | A signal of the peer's state. `undefined` while there is no peer.                                                                                                                                             |
| `injectBus(iwpc, name, contract)`                           | A signal of the `Bus` while there is an instance, otherwise `null`. `name` may be a signal.                                                                                                                   |
| `injectBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the context lives.                                                                                                                                                   |
| `injectChildren(iwpc)`                                      | A signal of this window's connected children. `[]` while there is no instance.                                                                                                                                |
| `injectWindowTree(iwpc, { interval?, timeout?, onError? })` | A signal of the result of `iwpc.tree()`. `undefined` until the first answer. It is asked again when the children change, and every `interval` ms if given. The options may be a signal; a change starts anew. |
| `injectCloseGuard(iwpc, guard)`                             | Adds a close guard while the context lives. `guard` is taken once and called at each request, so it reads the current values of your signals.                                                                 |

## The instance and its teardown {#instance}

<!-- example: angular.ts -->

- `injectIwpc` creates the instance in `afterNextRender` and disposes it when its context is destroyed.
- Called in a root-provided service, it gives one instance for the application, disposed when the application is destroyed.

## The parent connection {#parent}

`injectParent` in the example above connects to the opener, the parent frame or the `noopener` channel once `iwpc()` is the instance.

- It reads its options when it connects. They are not reactive.
- It never closes the connection when its context is destroyed. The connection belongs to the `Iwpc`.
- `injectParent` and `injectPeerState` are computed, so they follow the peer without waiting for change detection.
- When the parent's peer closes for a reason other than this page closing or disposing it, the connection is made anew: `peer` is `null` and `state` is `'connecting'` until the new parent page has attached the window. If nothing answers within `handshakeTimeout`, `state` is `'closed'` with the `error`, and no further attempt is made. See [Reload and reconnect](doc:reconnect#parent-reload).

## Peer state {#peer-state}

The parent side opens windows from event handlers, so it keeps the peer in a signal.

<!-- example: angular-parent.ts -->

## The bus {#bus}

The example above also opens a bus with `injectBus` and listens with `injectBusListener`. `injectBus` opens its bus in an effect, so its signal follows `iwpc` and `name` after the next change detection. See [The bus](doc:bus) for what a bus is.

After the instance has been disposed, the bus function gives `null` instead of throwing, because it opens the bus from an effect, where nothing could catch the error.

## The window tree {#tree}

`injectChildren`, `injectWindowTree` and `injectCloseGuard` are the window tree's part of this entry point. See [The window tree](doc:window-tree) for what the tree is and how a close request works.

- `injectWindowTree` asks one question at a time, and its value is `undefined` again once nothing subscribes to it.
- A `tree()` that rejects is reported to `onError`.
- `interval` and `timeout` must be positive. Another value throws a `RangeError`.

## On the server {#server}

`afterNextRender` does not run on the server, so no instance is created there and the signal of `injectIwpc` is `null`. That holds with an explicit `host` option too. Every function of this entry point does nothing unless `PLATFORM_ID` is `'browser'`, so on a custom platform with another id they stay `null` or `'connecting'`.

## Versions and tests {#versions}

- Supported: Angular {{supported:angular}} (peer dependency range `{{range:angular}}`).
- Tested: Angular {{tested:angular}}, the versions the package's tests install.
- The package's tests run zoneless, with the JIT compiler, including server rendering.
- Not covered by the package's tests: Angular 20 and 21, zone.js applications, hydration (`provideClientHydration`), and ahead-of-time compiled applications.

## Limits {#limits}

- The entry point has no decorators and no templates. It is ordinary ESM that imports `@angular/core` only: it is not built with the Angular compiler and not published in Angular Package Format.
- A `serve` handler or a bus listener runs from a message event, and it should write signals. With zone.js and without signals, change detection depends on zone.js having patched that event, which the tests do not cover.
- Options are plain objects read once: `injectIwpc` reads them when the instance is created, `injectParent` when it connects.
