`@silurus/iwpc/vue` has eight composables. They cover the same things as the other framework entry points: the instance, the parent connection, peer state, the bus and a bus listener, and from the window tree the children, the tree and a close guard. `vue` is an optional peer dependency of the package, so there is nothing extra to install.

Inputs may be a value, a ref or a getter. Outputs are read-only refs. Call the composables synchronously in `setup` or inside `effectScope().run`: each one ends with the scope it was called in.

## Functions {#api}

| Composable                                               | Returns                                                                                                                                                                                                             |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useIwpc(options?)`                                      | A shallow ref of the window's `Iwpc`: `null` in `setup` and on the server, the instance once the component is mounted, disposed on unmount. Options are read once.                                                  |
| `useParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each a computed ref. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.                                  |
| `usePeerState(peer)`                                     | A ref of the peer's state. `undefined` while there is no peer.                                                                                                                                                      |
| `useBus(iwpc, name, contract)`                           | A shallow ref of the `Bus` while there is an instance, otherwise `null`. `name` may be a ref.                                                                                                                       |
| `useBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the scope lives.                                                                                                                                                           |
| `useChildren(iwpc)`                                      | A ref of this window's connected children. `[]` while there is no instance.                                                                                                                                         |
| `useWindowTree(iwpc, { interval?, timeout?, onError? })` | A ref of the result of `iwpc.tree()`. `undefined` until the first answer. It is asked again when the children change, and every `interval` ms if given. The options may be a ref or a getter; a change starts anew. |
| `useCloseGuard(iwpc, guard)`                             | Adds a close guard while the scope lives. `guard` is taken once and called at each request, so it reads the current values of your refs.                                                                            |

## The instance and its teardown {#instance}

<!-- example: vue.ts -->

- `useIwpc` creates the instance in `onMounted` and disposes it when the component unmounts. Use one per window and share its ref with `provide` and `inject`.
- Called outside a component, in a detached `effectScope`, `useIwpc` creates the instance at once and disposes it when the scope stops.

## The parent connection {#parent}

`useParent` in the example above connects to the opener, the parent frame or the `noopener` channel once `iwpc` holds the instance.

- It reads its options when it connects. They are not reactive, and it does not connect again when they change.
- It never closes the connection when its component unmounts. The connection belongs to the `Iwpc`, which is disposed by the scope that called `useIwpc`.
- When the parent's peer closes for a reason other than this page closing or disposing it, the connection is made anew: `peer` is `null` and `state` is `'connecting'` until the new parent page has attached the window. If nothing answers within `handshakeTimeout`, `state` is `'closed'` with the `error`, and no further attempt is made. See [Reload and reconnect](doc:reconnect#parent-reload).

## Peer state {#peer-state}

The parent side opens windows from event handlers, so it keeps the peer in a ref. Use `shallowRef` for it.

<!-- example: vue-parent.ts -->

## The bus {#bus}

The example above also opens a bus with `useBus` and listens with `useBusListener`. See [The bus](doc:bus) for what a bus is.

After the instance has been disposed, the bus function gives `null` instead of throwing, because it opens the bus from an effect, where nothing could catch the error.

## The window tree {#tree}

`useChildren`, `useWindowTree` and `useCloseGuard` are the window tree's part of this entry point. See [The window tree](doc:window-tree) for what the tree is and how a close request works.

- `useWindowTree` asks one question at a time, and its value is `undefined` again once nothing subscribes to it.
- A `tree()` that rejects is reported to `onError`.
- `interval` and `timeout` must be positive. Another value throws a `RangeError`.

## On the server {#server}

Where there is no global `window`, nothing is created, with or without a `host` option. The ref of `useIwpc` is `null` on the server and in the first client render, so hydration sees the same output.

## Versions and tests {#versions}

- Supported: Vue {{supported:vue}} (peer dependency range `{{range:vue}}`).
- Tested: Vue {{tested:vue}}, the versions the package's tests install.
- The package's tests include server rendering.
- Not covered by the package's tests: Vue versions before 3.5, `<KeepAlive>`, and `<Suspense>` with `async setup`.

## Limits {#limits}

- Options are plain objects read once. They are not reactive.
- Keep peers and buses in `shallowRef`. Wrapping one in `ref` or `reactive` makes Vue proxy it, and the proxy is not the object the library handed out.
- After an `await` in `async setup` there is no active scope. Call the composables before it.
