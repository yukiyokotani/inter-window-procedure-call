`@silurus/iwpc/solid` has eight primitives. They cover the same things as the other framework entry points: the instance, the parent connection, peer state, the bus and a bus listener, and from the window tree the children, the tree and a close guard. `solid-js` is an optional peer dependency of the package, so there is nothing extra to install.

Inputs may be a value or an accessor. Outputs are accessors. Call the primitives in a component body or under `createRoot`: each one ends with the owner it was created under.

## Functions {#api}

| Primitive                                                   | Returns                                                                                                                                                                                                             |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWindowIwpc(options?)`                                | An accessor of the window's `Iwpc`: `null` in the component body and on the server, the instance after mount, disposed with the owner.                                                                              |
| `createParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each an accessor. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.                                     |
| `createPeerState(peer)`                                     | An accessor of the peer's state. `undefined` while there is no peer.                                                                                                                                                |
| `createBus(iwpc, name, contract)`                           | An accessor of the `Bus` while there is an instance, otherwise `null`. `name` may be an accessor.                                                                                                                   |
| `createBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the owner lives.                                                                                                                                                           |
| `createChildren(iwpc)`                                      | An accessor of this window's connected children. `[]` while there is no instance.                                                                                                                                   |
| `createWindowTree(iwpc, { interval?, timeout?, onError? })` | An accessor of the result of `iwpc.tree()`. `undefined` until the first answer. It is asked again when the children change, and every `interval` ms if given. The options may be an accessor; a change starts anew. |
| `createCloseGuard(iwpc, guard)`                             | Adds a close guard while the owner lives. `guard` is taken once and called at each request, so it reads the current values of your signals.                                                                         |

## The instance and its teardown {#instance}

<!-- example: solid.ts -->

- `createWindowIwpc` creates the instance in an effect and disposes it with the owner. Use one per window and share its accessor through context.
- It is not called `createIwpc`, because that is the core function, which has a different signature (`createIwpc(window, options)`).
- In Solid 2 an effect runs at the next flush, so the instance appears a microtask after the component function returned.
- After the owner is disposed, the accessors return `null`.

## The parent connection {#parent}

`createParent` in the example above connects to the opener, the parent frame or the `noopener` channel once `iwpc()` is the instance.

- It reads its options when it connects. They are not reactive.
- It never closes the connection when its owner is disposed. The connection belongs to the `Iwpc`.
- When the parent's peer closes for a reason other than this page closing or disposing it, the connection is made anew: `peer` is `null` and `state` is `'connecting'` until the new parent page has attached the window. If nothing answers within `handshakeTimeout`, `state` is `'closed'` with the `error`, and no further attempt is made. See [Reload and reconnect](doc:reconnect#parent-reload).

## Peer state {#peer-state}

The parent side opens windows from event handlers, so it keeps the peer in a signal.

<!-- example: solid-parent.ts -->

Solid 2 reads a function passed to a setter as an updater. Write `setChild(() => peer)`, as above, so that the code does not depend on that.

## The bus {#bus}

The example above also opens a bus with `createBus` and listens with `createBusListener`. When `name` or the instance changes, `createBus` closes the previous bus only once the accessor returns the new one, so no effect reads a closed bus. See [The bus](doc:bus) for what a bus is.

After the instance has been disposed, the bus function gives `null` instead of throwing, because it opens the bus from an effect, where nothing could catch the error.

## The window tree {#tree}

`createChildren`, `createWindowTree` and `createCloseGuard` are the window tree's part of this entry point. See [The window tree](doc:window-tree) for what the tree is and how a close request works.

- `createWindowTree` asks one question at a time, and its value is `undefined` again once nothing subscribes to it.
- A `tree()` that rejects is reported to `onError`.
- `interval` and `timeout` must be positive. Another value throws a `RangeError`.

## On the server {#server}

The server builds of Solid do not run effects, so no instance is created there and the accessor of `createWindowIwpc` returns `null`.

## Versions and tests {#versions}

- Supported: Solid {{supported:solid}} (peer dependency range `{{range:solid}}`).
- Tested: Solid {{tested:solid}}, the versions the package's tests install.
- The package's tests run against Solid 1.9 and Solid 2, on the client build and on the server build.
- Not covered by the package's tests: rendering to the DOM (the tests run the primitives under `createRoot`, without JSX), hydration, and the async features of Solid 2 (`Loading` boundaries, transitions).

## Limits {#limits}

- Options are plain objects read once: `createWindowIwpc` reads them when the instance is created, `createParent` when it connects.
- The instance is `null` in the component body. Read the accessor in an effect, in JSX or in an event handler.
