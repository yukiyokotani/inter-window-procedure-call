`@silurus/iwpc/svelte` has seven stores and one function. They cover the same things as the other framework entry points: the instance, the parent connection, peer state, the bus and a bus listener, and from the window tree the children, the tree and a close guard. `svelte` is an optional peer dependency of the package, so there is nothing extra to install.

The stores follow the store contract of `svelte/store`, and `$store` works in components of Svelte 4 and 5, runes mode included. Inputs may be a value or a store.

## Functions {#api}

| Function                                                   | Returns                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iwpcStore(options?)`                                      | A store of the window's `Iwpc`: created a microtask after the first subscriber arrives, disposed when the last one leaves. `null` otherwise and on the server.                                                                         |
| `parentStore(iwpc, { remote, … })`                         | A store of `{ peer, state, error }`. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away. Subscribing keeps `iwpc` alive.                               |
| `peerStateStore(peer)`                                     | A store of the peer's state. `undefined` while there is no peer. `peer` may be a store.                                                                                                                                                |
| `busStore(iwpc, name, contract)`                           | A store of the `Bus` while subscribed and there is an instance, otherwise `null`. `name` may be a store. Subscribing keeps `iwpc` alive.                                                                                               |
| `onBus(bus, method, listener)`                             | Subscribes to one bus notification and returns the function that stops it. Written for `onMount(() => onBus(…))`.                                                                                                                      |
| `childrenStore(iwpc)`                                      | A store of this window's connected children. `[]` while there is no instance.                                                                                                                                                          |
| `windowTreeStore(iwpc, { interval?, timeout?, onError? })` | A store of the result of `iwpc.tree()` while subscribed. `undefined` until the first answer. It is asked again when the children change, and every `interval` ms if given. The options are read once; make a new store to change them. |
| `closeGuardStore(iwpc, guard)`                             | Adds a close guard while subscribed (`$guard` in a component keeps it for the component's life). Its value says whether the guard is added. `guard` is taken once and called at each request, so read stores in it with `get()`.       |

## The instance and its teardown {#instance}

<!-- example: svelte.ts -->

- A store holds its resource while it has a subscriber. The first subscriber makes the instance, and the last one leaving disposes it and ends its connections. A later subscriber gets a new instance.
- `$store` in a component subscribes for the life of the component, so the stores can be created in a module and shared by the whole application.
- If the instance must outlive individual components, subscribe in the root component, for example with `$iwpc` in the root layout.

## The parent connection {#parent}

`parentStore` in the example above connects to the opener, the parent frame or the `noopener` channel while it has a subscriber. In a component, read `$parent.state` and call `$parent.peer?.notify.log(…)`.

- It reads its options once per instance. They are not reactive.
- It does not close the connection to the parent when it loses its subscribers. The connection belongs to the `Iwpc`.
- A store's value is current whenever it is read: a `parentStore` read with no subscriber shows the state its peer has now. Subscribing to one whose peer closed in the meantime starts a new connection, so the subscriber sees `'connecting'` and then the new peer. `get(store)` subscribes for a moment, so it does the same.
- When the parent's peer closes for a reason other than this page closing or disposing it, the connection is made anew: `peer` is `null` and `state` is `'connecting'` until the new parent page has attached the window. If nothing answers within `handshakeTimeout`, `state` is `'closed'` with the `error`, and no further attempt is made. See [Reload and reconnect](doc:reconnect#parent-reload).

## Peer state {#peer-state}

The parent side opens windows from event handlers, so it keeps the peer in a store of its own.

<!-- example: svelte-parent.ts -->

`get(iwpc)` on a store that nobody else subscribes to returns `null`, because a subscriber that leaves at once creates nothing. Call `get` from code that runs while a component is subscribed, as `open` does above.

## The bus {#bus}

The first example on this page opens a bus with `busStore` and listens with `onBus`. `busStore` closes its bus when it loses its subscribers. See [The bus](doc:bus) for what a bus is.

After the instance has been disposed, the bus function gives `null` instead of throwing, because it opens the bus from an effect, where nothing could catch the error.

## The window tree {#tree}

`childrenStore`, `windowTreeStore` and `closeGuardStore` are the window tree's part of this entry point. See [The window tree](doc:window-tree) for what the tree is and how a close request works.

- `windowTreeStore` asks one question at a time, and its value is `undefined` again once nothing subscribes to it.
- A `tree()` that rejects is reported to `onError`.
- `interval` and `timeout` must be positive. Another value throws a `RangeError`.

## On the server {#server}

No instance is created on the server: the store of `iwpcStore` holds `null`. The first client render also sees `null`, because the instance is created a microtask after the first subscriber.

## Versions and tests {#versions}

- Supported: Svelte {{supported:svelte}} (peer dependency range `{{range:svelte}}`).
- Tested: Svelte {{tested:svelte}}, the versions the package's tests install.
- The package's tests run compiled components on Svelte 5, on the client and on the server.
- On Svelte 4 the stores are tested against its `svelte/store` (`get`, `derived`, `writable`), not in compiled components.
- Not covered by the package's tests: hydration.

## Limits {#limits}

- Stores, not runes. A library that uses runes has to be compiled by the Svelte compiler in the application that installs it, which this package cannot arrange. Stores are plain JavaScript.
- In runes mode use `$store`, or `fromStore(store)` from `svelte/store` for an object with `.current`.
- Options are plain objects read once per instance. They are not reactive.
