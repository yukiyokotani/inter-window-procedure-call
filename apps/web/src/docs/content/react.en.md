`@silurus/iwpc/react` has hooks for React 18 and 19.

- StrictMode double mounting is safe: the instance of the discarded mount is disposed before the next one is created.
- No hook updates state after unmount.
- Every hook can render on the server. `useIwpc` returns `null` there and during the first client render.

| Hook                                    | Returns                                                                                                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useIwpc(options?)`                     | The window's `Iwpc`, created after mount and disposed on unmount. `null` on the server and during the first render. Options are read once.                                                   |
| `useParent(iwpc, { remote, … })`        | `{ peer, state, error }`. Connects to the opener, the parent frame or the `noopener` channel. `state` follows the peer: `'connecting'` before there is one, `'closed'` if connecting failed. |
| `usePeerState(peer)`                    | The peer's state, re-rendering on every change. `undefined` while there is no peer.                                                                                                          |
| `useBus(iwpc, name, contract)`          | A `Bus` while mounted, otherwise `null`.                                                                                                                                                     |
| `useBusListener(bus, method, listener)` | Subscribes to one bus notification. The latest `listener` is the one called.                                                                                                                 |

## Child side {#child}

<!-- example: react.tsx -->

## Parent side {#parent}

The parent opens windows from event handlers, so it keeps the peer in state:

<!-- example: react-parent.tsx -->

## A bus {#bus}

<!-- example: bus-react.tsx -->

## Things to know {#notes}

- `serve` handlers run outside render. They should close over stable things such as state setters and refs.
- The options of `useIwpc` are read once, when the component first renders. Later changes are ignored.
- The hooks never close a peer when their component unmounts. A connection belongs to the window's `Iwpc`, which is disposed by the component that called `useIwpc`.
