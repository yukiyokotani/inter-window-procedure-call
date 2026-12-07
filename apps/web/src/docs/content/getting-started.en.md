`@silurus/iwpc` is an RPC library for browser windows: popups, tabs, iframes and `noopener` windows. You declare the procedures in a contract, both windows import it, and calls are typed and validated from it. Messages are JSON-RPC 2.0.

## What it adds to postMessage {#why}

`window.postMessage` delivers one message. For call and return you have to build the rest:

- Nothing ties a response to its request.
- A payload is `unknown` until you narrow it, and nothing checks it.
- When the other window reloads or closes, the promises waiting on it stay pending.
- A `noopener` window has no `window.opener` to post to.

The library covers these four points:

- Each response is matched to its request.
- The receiving side validates every payload against a schema.
- A call always ends: with its response, a timeout, an abort, or the end of the session.
- A `noopener` window connects over a `BroadcastChannel`.

The state transitions of the connection protocol, reloads and races included, are formally verified for correctness (specified in TLA+, checked with TLC). What is verified is a model of the protocol within fixed bounds, not the implementation itself; see [Formal verification](doc:verification).

## Install {#install}

```sh
pnpm add @silurus/iwpc
```

The package has no runtime dependencies. You bring a schema library: the examples use `valibot`, and `zod`, `arktype` or anything else that implements [Standard Schema](https://standardschema.dev) works the same way. A framework is needed only for its own entry point, and each one is an optional peer dependency.

| Entry point             | Contents                                                                                                                          |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `@silurus/iwpc`         | `createIwpc`, `defineContract`, `implement`, transports, error classes, types. No framework.                                      |
| `@silurus/iwpc/angular` | Injection functions that return signals. Angular {{supported:angular}}, tested on {{tested:angular}}. See [Angular](doc:angular). |
| `@silurus/iwpc/react`   | Hooks. React {{supported:react}}, tested on {{tested:react}}. See [React](doc:react).                                             |
| `@silurus/iwpc/solid`   | Primitives. Solid {{supported:solid}}, tested on {{tested:solid}}. See [Solid](doc:solid).                                        |
| `@silurus/iwpc/svelte`  | Stores. Svelte {{supported:svelte}}, tested on {{tested:svelte}}. See [Svelte](doc:svelte).                                       |
| `@silurus/iwpc/vue`     | Composables. Vue {{supported:vue}}, tested on {{tested:vue}}. See [Vue](doc:vue).                                                 |
| `@silurus/iwpc/testing` | `createMemoryTransportPair`, an in-memory pipe for tests.                                                                         |

## A first call {#example}

A contract describes what one window offers. Both windows import the same file.

<!-- example: contract.ts -->

The parent opens the child and calls it:

<!-- example: parent.ts -->

The child serves its side and connects to the window that opened it:

<!-- example: child.ts -->

## The API in three parts {#api}

- `defineContract` declares procedures. A procedure with a `result` is a request: `peer.call.name(params)` returns a promise. A procedure without one is a notification: `peer.notify.name(params)` returns nothing and gets no answer.
- `implement(contract, handlers)` is the serving side. The handlers are type-checked against the contract and receive params that have already been validated.
- `createIwpc(window, { serve })` is the entry point, one per window. On the parent side `open`, `attach` and `connect` each resolve with a `Peer`; on the child side `parent` does. A `Peer` is the typed handle on one connection.

Handlers are passed when the instance is created, so every procedure is served from the moment a peer connects.

## With a UI framework {#frameworks}

The core entry point has no framework dependency. Create one instance per window, when the page starts or in its root component, and call `dispose()` when that is torn down. The demos on this site are built that way: the iwpc part of each one is a plain TypeScript module, and the page's UI only calls it.

There are entry points for [Angular](doc:angular), [React](doc:react), [Solid](doc:solid), [Svelte](doc:svelte) and [Vue](doc:vue). Each wraps the same things in that framework's own form: the instance, the parent connection, peer state, the bus and a bus listener, and from [the window tree](doc:window-tree) the children, the tree and a close guard.

## Next {#next}

- [Contracts and validation](doc:contracts): which side validates what.
- [Connection modes](doc:connection-modes): popups, `noopener`, iframes, custom transports.
- [Reload and reconnect](doc:reconnect): what happens when a window goes away.
