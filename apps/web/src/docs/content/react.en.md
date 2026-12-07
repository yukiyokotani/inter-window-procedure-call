`@silurus/iwpc/react` has eight hooks. They cover the same things as the other framework entry points: the instance, the parent connection, peer state, the bus and a bus listener, and from the window tree the children, the tree and a close guard. `react` is an optional peer dependency of the package, so there is nothing extra to install.

## Functions {#api}

| Hook                                                     | Returns                                                                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useIwpc(options?)`                                      | The window's `Iwpc`, created after mount and disposed on unmount. `null` on the server and during the first render. Options are read once.                                                                                                                                                               |
| `useParent(iwpc, { remote, … })`                         | `{ peer, state, error }`. Does nothing while `iwpc` is `null`; once it is the instance, connects to the opener, the parent frame or the `noopener` channel. `state` follows the peer: `'connecting'` before there is one, `'closed'` if connecting failed. Connects anew when the parent page goes away. |
| `usePeerState(peer)`                                     | The peer's state, re-rendering on every change. `undefined` while there is no peer.                                                                                                                                                                                                                      |
| `useBus(iwpc, name, contract)`                           | A `Bus` while mounted, otherwise `null`.                                                                                                                                                                                                                                                                 |
| `useBusListener(bus, method, listener)`                  | Subscribes to one bus notification. The latest `listener` is the one called.                                                                                                                                                                                                                             |
| `useChildren(iwpc)`                                      | This window's connected children, re-rendering when one joins or leaves. `[]` while there is no instance.                                                                                                                                                                                                |
| `useWindowTree(iwpc, { interval?, timeout?, onError? })` | The result of `iwpc.tree()`. `undefined` until the first answer. It is asked again when the children change, and every `interval` ms if given. A change of `interval` or `timeout` starts anew. The latest `onError` is the one called.                                                                  |
| `useCloseGuard(iwpc, guard)`                             | Adds a close guard while mounted. The latest `guard` is the one asked.                                                                                                                                                                                                                                   |

## The instance and its teardown {#instance}

<!-- example: react.tsx -->

- `useIwpc` creates the instance after mount and disposes it on unmount. Use one per window.
- StrictMode double mounting is safe: the instance of the discarded mount is disposed before the next one is created.
- `useIwpc` reads its options once, on the first render, so the `serve` handlers created then stay in use. Inside a handler, refer to things that are the same across renders, such as state setters and refs. A state value read directly stays at its value from the first render.

## The parent connection {#parent}

`useParent` in the example above connects to the opener, the parent frame or the `noopener` channel once `iwpc` is the instance.

- It reads `remote` when it connects. After a failed handshake it connects again only when a primitive option (`channel`, `origin`, a timeout) changes, never because an object has a new identity.
- It never closes the peer when its component unmounts. A connection belongs to the window's `Iwpc`, which is disposed by the component that called `useIwpc`.
- When the parent's peer closes for a reason other than this page closing or disposing it, the connection is made anew: `peer` is `null` and `state` is `'connecting'` until the new parent page has attached the window. If nothing answers within `handshakeTimeout`, `state` is `'closed'` with the `error`, and no further attempt is made. See [Reload and reconnect](doc:reconnect#parent-reload).

## Peer state {#peer-state}

The parent side opens windows from event handlers, so it keeps the peer in state. `usePeerState` subscribes once per peer.

<!-- example: react-parent.tsx -->

## The bus {#bus}

<!-- example: bus-react.tsx -->

`useBus` opens its bus for an `iwpc` and a `name`, and opens a new one when either changes. It reads `contract` when it opens. See [The bus](doc:bus) for what a bus is.

After the instance has been disposed, the bus function gives `null` instead of throwing, because it opens the bus from an effect, where nothing could catch the error.

## The window tree {#tree}

`useChildren`, `useWindowTree` and `useCloseGuard` are the window tree's part of this entry point. See [The window tree](doc:window-tree) for what the tree is and how a close request works.

A window that should not be closed while it has unsaved work adds a guard. `useChildren` re-renders as children join and leave:

<!-- example: tree-react.tsx -->

- `useWindowTree` asks one question at a time, and its value is `undefined` again once nothing subscribes to it.
- A `tree()` that rejects is reported to `onError`.
- `interval` and `timeout` must be positive. Another value throws a `RangeError`.

## On the server {#server}

Every hook can render on the server. `useIwpc` returns `null` there and during the first client render, so both renders produce the same output. The built entry starts with `'use client'`: under React Server Components the hooks are client code, and a component that calls them is a client component.

## Versions and tests {#versions}

- Supported: React {{supported:react}} (peer dependency range `{{range:react}}`).
- Tested: React {{tested:react}}, the versions the package's tests install.
- The package's tests run with StrictMode and with server rendering.
- Not covered by the package's tests: React 18.

## Limits {#limits}

- Options are read once: `useIwpc` reads them on the first render and ignores later changes.
- Arguments that are new objects on every render are fine, so `useMemo` is not needed for an inline contract or options object.
- No hook updates state after unmount.
