# @silurus/iwpc — Inter-Window Procedure Call

[![npm](https://img.shields.io/npm/v/@silurus/iwpc.svg)](https://www.npmjs.com/package/@silurus/iwpc)
[![npm downloads](https://img.shields.io/npm/dm/@silurus/iwpc.svg)](https://www.npmjs.com/package/@silurus/iwpc)
[![bundle size](https://img.shields.io/bundlephobia/minzip/@silurus/iwpc?label=minzip)](https://bundlephobia.com/package/@silurus/iwpc)
[![license](https://img.shields.io/npm/l/@silurus/iwpc.svg)](https://github.com/yukiyokotani/inter-window-procedure-call/blob/main/LICENSE)

Type-safe RPC between browser windows: popups, tabs, iframes and `noopener` windows. You write a **contract** once (schemas from zod, valibot, ArkType, or any [Standard Schema](https://standardschema.dev) library); both windows get typed calls, and every value that crosses the window boundary is validated. The wire format is JSON-RPC 2.0, and the connection protocol was model-checked in TLA+ before it was implemented.

➡️ **[Live demo](https://iwpc.silurus.dev)** — counter sync, async return values (color picker / confirm / text input, with call cancellation) and a fan-out to several windows, each in both connection modes.

## Why

`window.postMessage` is fine for one-off events but does not scale to call/return:

- Nothing correlates a request with its response — you wire that yourself.
- Every payload is `unknown` until you narrow it, and nothing checks it.
- A reloaded or closed window leaves your promises hanging.
- `noopener` windows have no `window.opener`, so there is nothing to post to.

IWPC gives you `await child.call.greet({ name: 'Ada' })` with a result typed from the contract, timeouts, cancellation that reaches the other window, a typed error hierarchy, and a connection that survives the other window reloading.

## Install

```sh
pnpm add @silurus/iwpc
# or
npm install @silurus/iwpc
```

There are no runtime dependencies. You bring a schema library (`valibot`, `zod` and `arktype` are used below; anything that implements Standard Schema works). A framework is only needed for its own optional entry point (`@silurus/iwpc/react`, `@silurus/iwpc/vue`, `@silurus/iwpc/solid`, `@silurus/iwpc/svelte`, `@silurus/iwpc/angular`); each is an optional peer dependency.

| Entry point             | What it has                                                                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@silurus/iwpc`         | `createIwpc`, `defineContract`, `implement`, transports, error classes, types. No framework.                                                                                                                              |
| `@silurus/iwpc/react`   | Hooks: `useIwpc`, `useParent`, `usePeerState`, `useBus`, `useBusListener`, `useChildren`, `useWindowTree`, `useCloseGuard`. React 18 or later (tested on 19.3).                                                           |
| `@silurus/iwpc/vue`     | Composables: `useIwpc`, `useParent`, `usePeerState`, `useBus`, `useBusListener`, `useChildren`, `useWindowTree`, `useCloseGuard`. Vue 3.3 or later (tested on 3.5).                                                       |
| `@silurus/iwpc/solid`   | Primitives: `createWindowIwpc`, `createParent`, `createPeerState`, `createBus`, `createBusListener`, `createChildren`, `createWindowTree`, `createCloseGuard`. Solid 1.9 and 2 (tested on 1.9 and 2.0).                   |
| `@silurus/iwpc/svelte`  | Stores: `iwpcStore`, `parentStore`, `peerStateStore`, `busStore`, `childrenStore`, `windowTreeStore`, `closeGuardStore`, and `onBus`. Svelte 4 and 5 (tested on 4.2 and 5.60).                                            |
| `@silurus/iwpc/angular` | Injection functions returning signals: `injectIwpc`, `injectParent`, `injectPeerState`, `injectBus`, `injectBusListener`, `injectChildren`, `injectWindowTree`, `injectCloseGuard`. Angular 20 or later (tested on 22.3). |
| `@silurus/iwpc/testing` | `createMemoryTransportPair`: an in-memory pipe for testing code that uses iwpc without windows.                                                                                                                           |

Size, minified and gzipped (measured on the built files in CI, which fails above measured + 10%): the core entry is 30.1 kB. On top of it a binding adds 1.7 to 1.8 kB (React 1.8, Vue 1.8, Solid 1.8, Svelte 1.7, Angular 1.8) and `@silurus/iwpc/testing` 0.8 kB. The published files are not minified and keep their comments; your bundler does that.

## 30-second example

A contract describes what each window offers. Both windows import it.

<!-- example: contract.ts -->

```ts
import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

// What the child offers the parent. Any Standard Schema library works.
export const childApi = defineContract({
  greet: {
    params: v.object({ name: v.string() }),
    result: v.string()
  }
});

// What the parent offers the child. No `result`: a notification.
export const parentApi = defineContract({
  log: { params: v.object({ line: v.string() }) }
});
```

The parent opens the child and calls it:

<!-- example: parent.ts -->

```ts
import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

// One iwpc per window. `serve` is what this window offers to its peers.
const iwpc = createIwpc(window, {
  serve: implement(parentApi, {
    log: ({ line }) => console.log(`child: ${line}`)
  })
});

async function openChild(): Promise<void> {
  // Call it from a click: open() calls window.open() for you.
  const child = await iwpc.open('/child/', { remote: childApi });
  const greeting = await child.call.greet({ name: 'Ada' }); // string
  console.log(greeting);
}

document.querySelector('button')?.addEventListener('click', () => {
  void openChild();
});
```

The child serves its side and connects to whoever opened it:

<!-- example: child.ts -->

```ts
import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

const iwpc = createIwpc(window, {
  serve: implement(childApi, {
    // `name` has been validated by the contract's schema.
    greet: ({ name }) => `Hello, ${name}!`
  })
});

// Finds the opener, the parent frame or the noopener channel by itself.
const parent = await iwpc.parent({ remote: parentApi });
parent.notify.log({ line: 'child is ready' });
```

That is the whole API shape:

- `defineContract` declares procedures. A procedure with a `result` is a **request** (`peer.call.name(params)` returns a promise); one without is a **notification** (`peer.notify.name(params)` returns nothing).
- `implement(contract, handlers)` is the other side: handlers are checked against the contract, and receive already validated params.
- `createIwpc(window, { serve })` is the entry point, one per window. `open` / `attach` / `connect` (parent side) and `parent` (child side) each resolve with a `Peer`, a typed handle on one connection.

The handlers are given when the window is created, so a peer can call the moment it connects. There is no "register before initialize" race.

## Contracts and validation

<!-- example: schemas.ts -->

```ts
import { defineContract } from '@silurus/iwpc';
import { type } from 'arktype';
import * as v from 'valibot';
import { z } from 'zod';

// Valibot, zod and ArkType all implement Standard Schema, and may be mixed.
export const api = defineContract({
  add: {
    params: z.object({ a: z.number(), b: z.number() }),
    result: z.number()
  },
  rename: {
    params: v.object({
      id: v.string(),
      name: v.pipe(v.string(), v.minLength(1))
    }),
    result: v.boolean()
  },
  tag: {
    params: type({ label: 'string' }),
    result: type('string[]')
  },
  // Procedures without `params` take no argument.
  reset: {}
});
```

- **The receiver validates.** The window that gets a request validates `params` before the handler runs, and the handler receives the schema's _output_ type (defaults and transforms applied). The window that made the call validates `result` and gets the schema's output type. The sender passes the _input_ type and does not validate, so a buggy or malicious peer cannot get past the receiver.
- A request with invalid params is answered with `-32602`; the caller rejects with `IwpcInvalidParamsError`, whose `issues` are the schema's messages and paths (plain data, never a remote stack). An invalid result rejects with `IwpcInvalidResultError`. A notification with invalid params is dropped and reported to `onProtocolError`.
- `params` must accept an object or an array (JSON-RPC by-name or by-position); a schema whose input is `any`, `unknown`, a function or an object that is neither a record nor an array (a `Date`, `Map`, `Set`, typed array, …) is a compile error. At run time a call, notification or bus emit whose params are not an object or an array throws (`TypeError`; a call rejects) before anything is sent. Procedures without input omit `params`.
- Method names must be strings, and not `''`, `'$/…'` (reserved), `'__proto__'`, `'then'` (a method named `then` would make `peer.call` a thenable, so `await peer.call` would send a request), `'toString'`, `'valueOf'`, `'toJSON'` (JavaScript calls them without being asked: `String(peer.call)`, a template literal, `+peer.call` or `JSON.stringify(peer.call)` would each send a request) or a name that reads as a number. A violation is a compile error where the types can see it and a `TypeError` from `defineContract` (and `bus()`) otherwise. `constructor` and the other `Object.prototype` names are allowed: plain-object checks read `constructor` but never call it, so reading, printing or serializing a facade sends nothing.
- Only `defineContract` makes a contract. `implement`, `remote` and `bus` ask for its result, so a hand-written object is a compile error; reuse procedures from another contract by name (`defineContract({ add: other.add })`). From JavaScript (or through a cast) the same checks run again at run time: `open`, `attach`, `connect` and `parent` reject with a `TypeError` for a `remote` that is not a valid contract, before any window opens or message is sent; `bus()` and `createIwpc()` throw one for an invalid bus contract or `serve`.
- `implement` wants exactly the contract's handlers: a missing or an extra one is an error, also for a handlers object that is not a literal. A notification's handler may return anything (the value is ignored). As with an event listener, a handler (or bus listener) that throws is reported as an uncaught error and the peer goes on; a promise it returns that rejects stays an unhandled rejection (`unhandledrejection`), so catch inside an `async` handler what you expect to fail.
- Schemas may validate asynchronously, and a schema that throws counts as a failed validation.
- Values travel by [structured clone](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm), not JSON: `Map`, `Set`, `Date`, typed arrays and `ArrayBuffer` arrive as themselves, class instances arrive as plain objects, functions and DOM nodes cannot be sent (the call rejects with `IwpcTransportError`).

### Generic code over contracts

`Peer<C>`, `Implementation<C>` and the call types work in generic code, so helpers need no casts at their call sites. Constrain the contract with `ContractDefinition` (or to a specific contract), and take `Implementation<ContractDefinition>` for "any implementation". Looking a method up by a generic name (`peer.call[method]`) is the one thing the compiler cannot do for an unknown contract, so such a helper states the signature it uses, once.

<!-- example: generic.ts -->

```ts
import { createIwpc, defineContract, implement } from '@silurus/iwpc';
import type {
  CallArgs,
  CallOptions,
  ContractDefinition,
  Implementation,
  IwpcOptions,
  Peer,
  RequestNames,
  ResultOutput
} from '@silurus/iwpc';
import * as v from 'valibot';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  log: { params: v.object({ line: v.string() }) }
});

// A peer of any contract that has `add`: members resolve on the constraint.
export async function sum<C extends typeof api>(peer: Peer<C>) {
  peer.notify.log({ line: 'adding' });
  return peer.call.add({ a: 1, b: 2 }, { timeout: 1_000 });
}

// Generic over the method. The compiler cannot look up `peer.call[method]`
// for an unknown contract, so the helper states the signature it relies on.
type RequestFn<C extends ContractDefinition, M extends RequestNames<C>> = (
  ...args: CallArgs<C, M, CallOptions>
) => Promise<ResultOutput<C, M>>;

export async function withRetry<
  C extends ContractDefinition,
  M extends RequestNames<C>
>(
  peer: Peer<C>,
  method: M,
  ...args: CallArgs<C, M, CallOptions>
): Promise<ResultOutput<C, M>> {
  const request = peer.call[method] as unknown as RequestFn<C, M>;
  for (let attempt = 1; ; attempt++) {
    try {
      return await request(...args);
    } catch (error) {
      if (attempt === 3) throw error;
    }
  }
}

// `Implementation<C>` widens to `Implementation<ContractDefinition>`, so
// helpers and wrappers can take any implementation.
export function serveWithDefaults(
  host: Window,
  serve: Implementation<ContractDefinition>,
  options: IwpcOptions = {}
) {
  return createIwpc(host, { timeout: 5_000, ...options, serve });
}

export const iwpc = serveWithDefaults(
  window,
  implement(api, { add: ({ a, b }) => a + b, log: () => {} })
);
```

## Connection modes

<!-- example: modes.ts -->

```ts
import { createIwpc, messagePortTransport } from '@silurus/iwpc';

import { childApi } from './contract';

const iwpc = createIwpc(window);

// Default: window.open() + a dedicated MessageChannel for this connection.
export const popup = () => iwpc.open('/child/', { remote: childApi });

// noopener: no window reference; the session runs over a BroadcastChannel.
// Same origin only.
export const detached = () =>
  iwpc.open('/child/', { remote: childApi, noopener: true });

// An iframe, possibly cross-origin: name the other side's exact origin.
export function embed(frame: HTMLIFrameElement) {
  return iwpc.attach(frame.contentWindow as Window, {
    remote: childApi,
    origin: 'https://embed.example'
  });
}

// Any other pipe: give iwpc a Transport. Here, a dedicated worker.
export function worker(url: URL) {
  const { port1, port2 } = new MessageChannel();
  const w = new Worker(url, { type: 'module' });
  w.postMessage({ port: port2 }, [port2]);
  return iwpc.connect(messagePortTransport(port1), {
    remote: childApi,
    role: 'parent'
  });
}
```

| Mode             | Parent calls                                     | Child calls                                     | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------- | ------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Window (default) | `iwpc.open(url, …)` or `iwpc.attach(win, …)`     | `iwpc.parent(…)`                                | The child posts `$/connect` to `window.opener` / `window.parent`; the parent answers and transfers one end of a new `MessageChannel`. All later traffic uses that port. Works cross-origin (name the origin).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `noopener`       | `iwpc.open(url, { noopener: true, … })`          | `iwpc.parent(…)`                                | No window reference exists, so parent and child find each other over a `BroadcastChannel` named by a one-time id the parent puts in the child's URL (`__iwpc`); the child's tab keeps it, so a later page of that tab (after a navigation) finds its parent too. Same origin only. One live tab per child: a duplicated tab's `parent()` rejects with `IwpcHandshakeError`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Custom transport | `iwpc.connect(transport, { role: 'parent', … })` | `iwpc.connect(transport, { role: 'child', … })` | One transport carries one session; when it closes, the peer closes, and when the session ends for another reason (a goodbye, a heartbeat that went unanswered, the back/forward cache) the peer closes too and closes the transport: it never reports `reconnecting`. A transport that is already closed is refused (`IwpcHandshakeError`). Implement the small `Transport` interface (`send`, `onMessage`, `onClose`, `close`, `closed`) for a WebSocket, a worker, a test double; `onClose` must also call a listener added after the transport closed (once, asynchronously). A JSON-encoding transport works as long as your own params and results are JSON values (no `Date`, `Map` or nested `undefined`); a `void` result is sent as `null` and read back as `undefined` (a result schema that accepts `null`, such as `unknown()` or `nullish()`, sees `null`). |

Whichever mode, the child always starts the handshake (only the child knows when its page is ready), and the child code is the same: `iwpc.parent()` picks `window.opener`, else `window.parent`, and only in a window that has neither, the `noopener` channel named in the URL. A `noopener` child reaches only its own origin: `parent({ origin })` naming another origin rejects with `TypeError`.

```mermaid
sequenceDiagram
    autonumber
    participant P as Parent
    participant C as Child
    P->>C: window.open(url)
    Note over C: page loads, createIwpc, iwpc.parent()
    C->>P: $/connect {protocol, epoch} via postMessage to opener
    Note over P: accepts only the window it opened, from the allowed origin
    P-->>C: $/connect result + one end of a new MessageChannel
    Note over P,C: both peers are now connected
    P->>C: greet {name: "Ada"}
    C-->>P: "Hello, Ada!"
```

`open()` calls `window.open` synchronously, so call it from a user gesture or the browser blocks the popup (the promise then rejects with `IwpcHandshakeError`). `open`, `attach`, `connect` and `parent` resolve with the `Peer` once it is connected; they reject with `IwpcHandshakeError` when it does not connect in time (`handshakeTimeout`, default 10 s) or the window closes first, `IwpcAbortError` when their `signal` aborts, `IwpcDisposedError` after `dispose()`.

## Errors

Every error iwpc produces extends `IwpcError`. Errors from the other window are rebuilt from the JSON-RPC error object: the class tells you what happened, you never get a remote stack.

| Class                     | Rejects when                                                                                                                                                                                                                                                                                                                                                                                                   | Useful fields                                                                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `IwpcTimeoutError`        | The call's `timeout` elapsed (default 30 s) before a response.                                                                                                                                                                                                                                                                                                                                                 | `method`, `timeout`                                                                       |
| `IwpcAbortError`          | The call's (or `open()`'s) `signal` aborted. The remote handler was told (`$/cancel`).                                                                                                                                                                                                                                                                                                                         | `method`, `cause` (the signal's reason)                                                   |
| `IwpcConnectionLostError` | The session ended before the answer (the other window reloaded, closed or said goodbye), or the peer was not connected: calls are never queued.                                                                                                                                                                                                                                                                |                                                                                           |
| `IwpcDisposedError`       | The peer or the `createIwpc` instance was closed: `dispose()`, `peer.close()`, or a peer that closed for good (its window closed, `bye`). Also a call made on such a peer, and `open`/`attach`/`connect`/`parent` after `dispose()`.                                                                                                                                                                           |                                                                                           |
| `IwpcHandshakeError`      | The connection could not be established: timeout, popup blocked, window closed first.                                                                                                                                                                                                                                                                                                                          |                                                                                           |
| `IwpcMethodNotFoundError` | The other window does not serve that method.                                                                                                                                                                                                                                                                                                                                                                   | `method`                                                                                  |
| `IwpcInvalidParamsError`  | The other window's schema rejected the params.                                                                                                                                                                                                                                                                                                                                                                 | `method`, `issues`                                                                        |
| `IwpcInvalidResultError`  | The result did not match the contract's `result` schema.                                                                                                                                                                                                                                                                                                                                                       | `method`, `issues`                                                                        |
| `IwpcRemoteError`         | The remote handler threw (`-32000`), or the other window answered with another error code.                                                                                                                                                                                                                                                                                                                     | `code`, `data` (`{ name }` only), `remoteName`                                            |
| `IwpcTransportError`      | The request could not be sent (the payload cannot be structured-cloned, or the transport is closed). The session stays up.                                                                                                                                                                                                                                                                                     |                                                                                           |
| `IwpcProtocolError`       | Mostly reported to `onProtocolError`, not thrown: a message that was dropped (malformed, unexpected, notification with invalid params). A call rejects with it when the other side answers "invalid request" (`-32600`, e.g. params that are not an object or array from a peer that does not check them; iwpc itself refuses those with a `TypeError` before sending) or its method name is reserved (`$/…`). | `reason`, `detail` (`id`, `method`, `code`, `message`, `issues`; never params or results) |

<!-- example: errors.ts -->

```ts
import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcInvalidParamsError,
  IwpcRemoteError,
  IwpcTimeoutError,
  type Peer
} from '@silurus/iwpc';

import type { childApi } from './contract';

export async function greet(child: Peer<typeof childApi>): Promise<string> {
  try {
    return await child.call.greet({ name: 'Ada' });
  } catch (error) {
    if (error instanceof IwpcTimeoutError) return 'too slow';
    if (error instanceof IwpcConnectionLostError) return 'child went away';
    if (error instanceof IwpcInvalidParamsError) {
      // What the other window's schema complained about.
      return error.issues.map((issue) => issue.message).join('; ');
    }
    if (error instanceof IwpcRemoteError)
      return `child threw ${error.remoteName}`;
    if (error instanceof IwpcAbortError) return 'cancelled';
    throw error;
  }
}
```

## Cancellation and timeouts

<!-- example: cancellation.ts -->

```ts
import {
  createIwpc,
  defineContract,
  implement,
  type Peer
} from '@silurus/iwpc';
import * as v from 'valibot';

const api = defineContract({
  search: {
    params: v.object({ query: v.string() }),
    result: v.array(v.string())
  }
});

// The callee: `ctx.signal` aborts when the caller cancels or the session ends.
export const iwpc = createIwpc(window, {
  serve: implement(api, {
    search: async ({ query }, { signal }) => {
      const response = await fetch(`/search?q=${query}`, { signal });
      return (await response.json()) as string[];
    }
  }),
  timeout: 10_000 // default for every call of this window (30 s if omitted)
});

// The caller: a timeout and a signal, per call.
export async function search(peer: Peer<typeof api>, query: string) {
  const controller = new AbortController();
  const results = peer.call.search(
    { query },
    { timeout: 2_000, signal: controller.signal }
  );
  // controller.abort() rejects `results` with IwpcAbortError *and* fires the
  // signal of the handler running in the other window.
  return { results, cancel: () => controller.abort() };
}
```

- Aborting a call rejects it locally with `IwpcAbortError` **and** sends `$/cancel`, so the remote handler's `ctx.signal` fires and it can stop its work. (In 0.2, abort only abandoned the local promise.) The handler is answered at once (`-32001`, which the caller ignores); whatever it does later is dropped.
- A call that times out does the same: it rejects with `IwpcTimeoutError` and sends `$/cancel`, so a handler the caller gave up on does not run on until the session ends.
- `ctx.signal` also aborts when the session ends (the caller reloaded or closed), so handlers can release resources. For a notification handler it aborts only when the session ends.
- Every call ends: through its response, its `timeout`, its `signal`, or the end of the session, whichever comes first. A peer that vanishes without a trace costs you at most the call's timeout. Turn on a heartbeat (`heartbeat: { interval, timeout }` on a connection) to notice a dead link sooner. It may run on one side only: a side whose heartbeat gives up on the session tells the other side, and the two reconnect once both run again. The timeout counts only once a ping has gone unanswered for `timeout - interval`, and a page whose timers ran late (a background tab, a long task) first reads the answers that arrived meanwhile, so throttling alone does not end a healthy session. A side that was only slow (a long task, a throttled background tab) is therefore reconnected, not lost: its pending calls reject with `IwpcConnectionLostError`. Over `connect()` there is no reconnecting, so a heartbeat that gives up closes the peer; choose a timeout that a busy page meets. A call whose result is still being validated by an asynchronous schema is pending too: its `signal`, its timeout, the back/forward cache and the end of the session end it as they end any other call.
- A handler's `ctx.peer` is the connection the call arrived on, so a window that serves several peers can tell them apart (compare it with the `Peer`s you hold).

## Reload and reconnect

The `Peer` you hold is the same object across reloads of the other window. When the child reloads, calls that were pending reject with `IwpcConnectionLostError`, handlers that were running are aborted, and the child — which always initiates — connects again with a new session. The parent's peer goes `connected → reconnecting → connected`; you do not reopen anything.

A child that is reconnecting keeps trying, with a new attempt every `handshakeTimeout`, until the parent answers, the parent page says goodbye, or you dispose it: a parent tab that was frozen or busy for a while is found again. Only the first connection gives up after `handshakeTimeout`.

<!-- example: reload.ts -->

```ts
import type { Peer } from '@silurus/iwpc';

import type { childApi } from './contract';

// The Peer object is the same across reloads of the other window.
export function watch(child: Peer<typeof childApi>): void {
  child.onStateChange((state, reason) => {
    // 'connecting' → 'connected' ⇄ 'reconnecting' → 'closed'
    console.log(state, reason);
  });
}
```

```mermaid
stateDiagram-v2
    [*] --> connecting
    connecting --> connected: handshake done
    connecting --> closed: handshake timeout
    connected --> reconnecting: other window reloaded or said bye
    reconnecting --> connected: other window is back
    connected --> closed: close, dispose or window closed
    reconnecting --> closed: close, dispose or window closed
    closed --> [*]
```

`closed` is final. The close reason (second argument of the listener) is one of `disposed`, `bye`, `handshakeTimeout`, `attemptsExhausted`, `windowClosed` and `transportClosed`. When a parent holds a window reference (`open()` without `noopener`, `attach()`) it notices a closed window within 250 ms. A popup that navigates to another origin ends its session (the connected page is gone), and browsers then differ: WebKit reports the window closed and cuts the popup's `opener`, so the parent closes with `windowClosed` even though the window is still open; Chromium also cuts the `opener` but keeps the window reference. In both, the page reached that way, and any page that comes back to your origin in that popup, has no `window.opener`, so it cannot connect to the parent again; `noopener` cannot help there either, because a `BroadcastChannel` reaches only its own origin. This applies only to a popup that navigates to another site: one opened there from the start (`open(url, { origin })`) stays connected and reloads normally in all three engines. In `noopener` mode there is no reference: a goodbye or a lost heartbeat makes the parent wait for the child page to come back, and a child page that is gone for good is noticed through its Web Lock (each `noopener` child holds one while it is open): when the lock stays free for `handshakeTimeout` while the parent is `reconnecting`, the parent closes with `windowClosed`. A child page that stays in the back/forward cache that long gives up its lock too and counts as gone. Without Web Locks (an insecure context) the parent waits until you close it. A child also stops looking for a popup opener that closed (reason `windowClosed`). For a parent that may vanish without a goodbye (a crash) where the child cannot see it close (`noopener`, an iframe), bound the search with `parent({ maxAttempts })`: after a lost session the child starts one `$/connect` attempt per `handshakeTimeout`, reposting each with growing pauses (at most 1 s apart), and closes with `attemptsExhausted` when none is left. All peers say goodbye on `pagehide`, and `iwpc.dispose()` closes every peer and bus.

**The back/forward cache.** A page that the browser keeps in its back/forward cache (`pagehide` with `persisted`) is suspended, not disposed: each peer that is connected tells the other side (`$/bye` with `suspended`) and ends its session, so its pending calls reject with `IwpcConnectionLostError` and its handlers are aborted, exactly as for a reload. A bus stops listening. When the page comes back (`pageshow` with `persisted`), a child reconnects on its own, a parent waits for its child to do so, and buses listen again; the instance and its `Peer` objects stay usable. Nothing that happened while the page was in the cache is delivered. A peer over a custom transport (`connect()`) cannot come back: its one session ends and it closes.

**When the parent page goes away.** A parent that reloads or navigates away says goodbye, and its children's peers close (reason `bye`): the new page is a different program, with its own procedures and state, so nothing adopts the old connection. To connect to the new page, the child calls `parent()` again once its peer has closed (it returns a new peer), and the new page attaches the window again (an iframe it renders, or a popup it finds again with `open('', 'name')`). `parent()` also connects anew after a failed handshake; while its connection is live it returns the same promise.

The framework bindings below make that second `parent()` call themselves: when the parent's peer closes for any reason other than this page closing or disposing it, `useParent` and its equivalents give `peer: null` and `state: 'connecting'`, then the new peer once the new page has attached the window. If nothing answers within `handshakeTimeout` (10 s by default) they give `state: 'closed'` with the `error`, and do not try again by themselves. So after the parent window was closed, a child shows `'connecting'` for that long before it shows `'closed'`.

**One peer per window.** `open()` and `attach()` refuse a window that already has a live peer of the same `createIwpc` instance (`IwpcHandshakeError`): two peers would both answer the child.

## Window tree

The windows an instance opens (`open()`) or attaches (`attach()`) are its children, and each child knows its parent: together they form a tree. Each window has an id (`iwpc.windowId`, kept for the tab across reloads) and a path from its root (`iwpc.path`). `iwpc.children` lists the connected children (`onChildrenChange` reports changes), and `iwpc.tree()` asks each window below for its own children. A `connect()` peer is not part of the tree.

**Lifetimes.** A child opened with `lifetime: 'bound'` (the default for `open()`) closes when its parent's page ends for good, and so do its own bound children. One opened `'detached'` (the default for `attach()`) becomes a root instead. When the parent page reloads, a bound child closes by default (`onParentReload: 'close'`); with `'keep'` it waits `adoptTimeout` ms (10 s by default) for the next page to call `iwpc.adopt(windowId, { remote })` (`iwpc.keptWindows` lists the candidates), and closes if it is not adopted.

**Closing on request.** `peer.closeWindow()` closes a child and its bound descendants. It first asks each of them (`onCloseRequest` and `iwpc.addCloseGuard`): any refusal, error or missing answer within `closeRequestTimeout` (10 s by default) refuses the request, and then nothing closes. The result says which window refused. `{ force: true }` asks nobody. `iwpc.closeWindow()` closes this window the same way. While a window takes part in a close request, its `open()` and `attach()` reject with `IwpcClosingError`.

<!-- example: tree.ts -->

```ts
import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

const iwpc = createIwpc(window, {
  serve: implement(parentApi, { log: ({ line }) => console.log(line) }),
  // Asked before this window is closed by a request; `false` refuses.
  onCloseRequest: () => !hasUnsavedWork()
});

export async function openEditor(): Promise<void> {
  // 'bound' (the default for open()): it closes when this page ends for
  // good or reloads. 'detached': it becomes a root instead.
  const editor = await iwpc.open('/editor.html', {
    remote: childApi,
    lifetime: 'bound'
  });
  console.log(editor.windowId, iwpc.children.length);

  // Asks the editor and its bound descendants first; any of them may refuse.
  const result = await editor.closeWindow();
  if (!result.closed && result.reason === 'refused') {
    console.log('kept open by', result.by.at(-1));
  }
}

// The windows below this one, each asked for its own children.
export async function printTree(): Promise<void> {
  console.log(JSON.stringify(await iwpc.tree(), null, 2));
}

declare function hasUnsavedWork(): boolean;
```

**How a child notices that its parent ended.** A parent says goodbye from `pagehide`, but that message is not always delivered (WebKit loses it about one time in six to twelve). A child also watches its parent's window (when it has a reference), and on the same origin each page holds a Web Lock that the other side waits for: the browser releases it when the page closes, reloads or navigates, and in Chromium when it crashes. Between two origins, in a frame whose storage is partitioned, or without Web Locks (an insecure context), a `noopener` child relies on the goodbye and on the heartbeat (`heartbeat` option) to notice.

**Window identity.** A page takes its window's id and parent back only when it is that window's next page (a reload, a navigation in the same tab, the back/forward cache, a reload after a crash). Where Web Locks exist, a page whose window another live page still shows is a copy: a duplicated tab, a popup that copied its opener's `sessionStorage` or a cloned `iframe` element gets a new id and no parent, and the original keeps both. Without Web Locks, a tab duplicated while the original shows a page without iwpc may share its id. The cases and their limits are listed in `docs/DESIGN.md` ("Window identity").

**Limits.** A child whose page never calls `parent()` counts as gone at the adopt timeout. A frame cannot be kept across its parent's reload. Re-adoption needs the child to find the new page: a popup whose opener reference the browser cut (WebKit, after navigating to another site) cannot be adopted.

## The bus

For "tell every window of this app that something happened", without a connection per window: a bus is a validated, fire-and-forget broadcast over a named `BroadcastChannel`, same origin only. A contract for a bus holds notifications only.

<!-- example: bus.ts -->

```ts
import { createIwpc, defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

const iwpc = createIwpc(window);

// Every same-origin window that opens 'app-events' sees the notifications.
const bus = iwpc.bus('app-events', events);

bus.emit.themeChanged({ theme: 'dark' });
const off = bus.on.themeChanged(({ theme }) => {
  document.documentElement.dataset['theme'] = theme;
});

// Later:
off();
bus.close();
```

A bus does not receive its own emits, nor do other buses of the same name from the same `Iwpc`: every `iwpc.bus(name, …)` of one instance shares one channel, so two components of one window that each open the bus do not hear each other, only other windows. Each has its own contract and listeners, and the channel closes when the last of them closes. Receivers validate and drop (and report) what does not match their contract; two buses of one name with different contracts each go by their own. To fan out to windows you opened, loop over their peers instead (`for (const child of children) child.notify.increment()`); the demo's fan-out page does that.

`iwpc.bus()` throws `IwpcDisposedError` once the instance was disposed. The bus functions of the framework bindings give `null` then instead (a `name` that changes after the instance was disposed, for example), because they open the bus from an effect, where nothing could catch the error.

## React

`@silurus/iwpc/react` has the hooks the demo needs, designed for React 19 and 18: StrictMode double mounting is safe (the instance for the discarded mount is disposed before the next is created), nothing updates state after unmount, and every hook renders on the server. The built entry starts with `'use client'`: under React Server Components the hooks are client code, and a component that calls them is a client component.

| Hook                                                     | Returns                                                                                                                                                                                                      |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `useIwpc(options?)`                                      | The window's `Iwpc`, created after mount and disposed on unmount; `null` on the server and during the first render. Options are read once.                                                                   |
| `useParent(iwpc, { remote, … })`                         | `{ peer, state, error }`: connects to the opener / parent frame / noopener channel. `state` follows the peer (`'connecting'` before, `'closed'` if it failed). Connects anew when the parent page goes away. |
| `usePeerState(peer)`                                     | The peer's state (`undefined` while there is no peer), re-rendering on every change.                                                                                                                         |
| `useBus(iwpc, name, contract)`                           | A `Bus` while mounted, else `null`.                                                                                                                                                                          |
| `useBusListener(bus, method, listener)`                  | Subscribes to one bus notification; the latest `listener` is always called.                                                                                                                                  |
| `useChildren(iwpc)`                                      | This window's connected children, re-rendering when one joins or leaves; `[]` without an instance.                                                                                                           |
| `useWindowTree(iwpc, { interval?, timeout?, onError? })` | `iwpc.tree()`: `undefined` until the first answer, asked again when the children change and every `interval` ms if given. A change of `interval` or `timeout` starts anew; the latest `onError` is called.   |
| `useCloseGuard(iwpc, guard)`                             | Adds a close guard while mounted; the latest `guard` is the one asked.                                                                                                                                       |

<!-- example: react.tsx -->

```tsx
import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi, parentApi } from './contract';

export function Child() {
  const [lastLine, setLastLine] = useState('');

  // One per window: created after mount, disposed on unmount (StrictMode safe).
  const iwpc = useIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        setLastLine(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame; `state` re-renders on every change.
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  return (
    <button
      disabled={state !== 'connected'}
      onClick={() => parent?.notify.log({ line: 'clicked' })}
    >
      {state} {lastLine}
    </button>
  );
}
```

The parent side opens windows from event handlers, so it keeps the peer in state:

<!-- example: react-parent.tsx -->

```tsx
import type { Peer } from '@silurus/iwpc';
import { useIwpc, usePeerState } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi } from './contract';

export function Parent() {
  const iwpc = useIwpc();
  const [child, setChild] = useState<Peer<typeof childApi> | null>(null);
  const state = usePeerState(child); // undefined until there is a peer

  const open = async () => {
    if (iwpc !== null) {
      setChild(await iwpc.open('/child/', { remote: childApi }));
    }
  };

  return (
    <button onClick={open}>
      {state === undefined ? 'Open child' : `Child ${state}`}
    </button>
  );
}
```

A window that should not be closed while it has unsaved work adds a guard; `useChildren` re-renders as children join and leave:

<!-- example: tree-react.tsx -->

```tsx
import { useChildren, useCloseGuard, useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';

export function Editor() {
  const [dirty, setDirty] = useState(false);
  const iwpc = useIwpc();

  // Refuses close requests while there are unsaved changes.
  useCloseGuard(iwpc, () => !dirty);

  // This window's children, re-rendering when one joins or leaves.
  const children = useChildren(iwpc);

  return (
    <textarea
      onChange={() => setDirty(true)}
      placeholder={`${children.length} windows open from here`}
    />
  );
}
```

<!-- example: bus-react.tsx -->

```tsx
import { defineContract } from '@silurus/iwpc';
import { useBus, useBusListener, useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';
import * as v from 'valibot';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function ThemeSync() {
  const iwpc = useIwpc();
  const bus = useBus(iwpc, 'app-events', events);
  const [theme, setTheme] = useState('light');
  useBusListener(bus, 'themeChanged', ({ theme }) => setTheme(theme));

  return (
    <button onClick={() => bus?.emit.themeChanged({ theme: 'dark' })}>
      {theme}
    </button>
  );
}
```

`serve` handlers run outside render, so they close over stable things (state setters, refs). The options of `useIwpc` are read once, when the component first renders.

Hooks are robust to arguments that are new objects on every render, so you do not need `useMemo`: an inline `defineContract(…)` or options object is fine. What each hook does with them: `useIwpc` reads its options once (first render); `useParent` reads `remote` when it connects, and after a failed handshake retries only when a primitive option (`channel`, `origin`, a timeout) changes, never for a new object identity; `useBus` opens its bus for an `iwpc` and `name` (reopening when either changes, never rendering without a bus in between) and reads `contract` when it opens; `useBusListener` always calls the latest `listener`; `usePeerState` subscribes once per peer. The hooks never close a peer when their component unmounts: the connection belongs to the `Iwpc` of the window, which the component that called `useIwpc` disposes.

## Vue

`@silurus/iwpc/vue` has the same eight as composables, for Vue 3.3 and later (tested on 3.5). Inputs may be a value, a ref or a getter; outputs are read-only refs. Call them synchronously in `setup` (or inside `effectScope().run`): each ends with the scope it was called in.

| Composable                                               | Returns                                                                                                                                                                                        |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `useIwpc(options?)`                                      | A shallow ref of the window's `Iwpc`: `null` in `setup` and on the server, the instance once the component is mounted, disposed on unmount. Options are read once.                             |
| `useParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each a computed ref. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.             |
| `usePeerState(peer)`                                     | A ref of the peer's state (`undefined` while there is no peer).                                                                                                                                |
| `useBus(iwpc, name, contract)`                           | A shallow ref of the `Bus` while there is an instance, else `null`. `name` may be a ref.                                                                                                       |
| `useBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the scope lives.                                                                                                                                      |
| `useChildren(iwpc)`                                      | A ref of this window's connected children; `[]` without an instance.                                                                                                                           |
| `useWindowTree(iwpc, { interval?, timeout?, onError? })` | A ref of `iwpc.tree()`: `undefined` until the first answer, asked again when the children change and every `interval` ms if given. The options may be a ref or a getter: a change starts anew. |
| `useCloseGuard(iwpc, guard)`                             | Adds a close guard while the scope lives. `guard` is taken once and called at each request, so it reads the refs' current values.                                                              |

<!-- example: vue.ts -->

```ts
import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/vue';
import { ref } from 'vue';

import { childApi, parentApi } from './contract';

// Call it in the child page's root component: `<script setup>` or `setup()`.
export function useChild() {
  const lastLine = ref('');

  // One per window: created when the component is mounted, disposed when
  // it unmounts.
  const iwpc = useIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        lastLine.value = `greeted ${name}`;
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc` holds the instance.
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  const log = () => parent.value?.notify.log({ line: 'clicked' });

  // In the template: <button :disabled="state !== 'connected'" @click="log">
  return { state, lastLine, log };
}
```

<!-- example: vue-parent.ts -->

```ts
import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  useBus,
  useBusListener,
  useIwpc,
  usePeerState
} from '@silurus/iwpc/vue';
import * as v from 'valibot';
import { ref, shallowRef } from 'vue';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function useParentPage() {
  const iwpc = useIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a ref. A peer has private state: use `shallowRef`, not `ref`.
  const child = shallowRef<Peer<typeof childApi> | null>(null);
  const childState = usePeerState(child); // undefined until there is a peer
  const open = async () => {
    if (iwpc.value !== null) {
      child.value = await iwpc.value.open('/child/', { remote: childApi });
    }
  };

  // A bus shared by every same-origin window that opens 'app-events'.
  const theme = ref<'light' | 'dark'>('light');
  const bus = useBus(iwpc, 'app-events', events);
  useBusListener(bus, 'themeChanged', (params) => {
    theme.value = params.theme;
  });
  const goDark = () => bus.value?.emit.themeChanged({ theme: 'dark' });

  return { childState, open, theme, goDark };
}
```

What to know:

- The instance is created in `onMounted`, so the ref is `null` in the first render on the client as it is on the server, and hydration sees the same output. Called outside a component (in a detached `effectScope`), `useIwpc` creates the instance at once. Where there is no global `window` (a server) nothing is created, with or without `host`.
- Options are plain objects read once: `useIwpc` reads its options when the instance is created, `useParent` when it connects. They are not reactive, and there is no retry when they change.
- Keep peers and buses in `shallowRef`. Wrapping one in `ref` or `reactive` makes Vue proxy it, and the proxy is not the object the library handed out.
- `useParent` never closes the connection when its component unmounts: the connection belongs to the `Iwpc`, which the scope that called `useIwpc` disposes. Use one `useIwpc` per window and share its ref with `provide` / `inject`.
- Not covered by the package's tests: `<KeepAlive>`, `<Suspense>` with `async setup` (after an `await` there is no active scope; call the composables before it), and Vue versions before 3.5.

## Solid

`@silurus/iwpc/solid` has the same eight as primitives, for Solid 1.9 and Solid 2 (tested against both). Inputs may be a value or an accessor; outputs are accessors. Call them in a component body or under `createRoot`: each ends with the owner it was created under.

| Primitive                                                   | Returns                                                                                                                                                                                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWindowIwpc(options?)`                                | An accessor of the window's `Iwpc`: `null` in the component body and on the server, the instance after mount, disposed with the owner.                                                         |
| `createParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each an accessor. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.                |
| `createPeerState(peer)`                                     | An accessor of the peer's state (`undefined` while there is no peer).                                                                                                                          |
| `createBus(iwpc, name, contract)`                           | An accessor of the `Bus` while there is an instance, else `null`. `name` may be an accessor.                                                                                                   |
| `createBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the owner lives.                                                                                                                                      |
| `createChildren(iwpc)`                                      | An accessor of this window's connected children; `[]` without an instance.                                                                                                                     |
| `createWindowTree(iwpc, { interval?, timeout?, onError? })` | An accessor of `iwpc.tree()`: `undefined` until the first answer, asked again when the children change and every `interval` ms if given. The options may be an accessor: a change starts anew. |
| `createCloseGuard(iwpc, guard)`                             | Adds a close guard while the owner lives. `guard` is taken once and called at each request, so it reads the signals' current values.                                                           |

<!-- example: solid.ts -->

```ts
import { implement } from '@silurus/iwpc';
import { createParent, createWindowIwpc } from '@silurus/iwpc/solid';
import { createSignal } from 'solid-js';

import { childApi, parentApi } from './contract';

// Call it in the body of the child page's root component.
export function createChild() {
  const [lastLine, setLastLine] = createSignal('');

  // One per window: created after mount, disposed with the component.
  const iwpc = createWindowIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        setLastLine(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc()` is the instance.
  const { peer: parent, state } = createParent(iwpc, { remote: parentApi });

  const log = () => parent()?.notify.log({ line: 'clicked' });

  // In JSX: <button disabled={state() !== 'connected'} onClick={log}>
  return { state, lastLine, log };
}
```

<!-- example: solid-parent.ts -->

```ts
import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  createBus,
  createBusListener,
  createPeerState,
  createWindowIwpc
} from '@silurus/iwpc/solid';
import { createSignal } from 'solid-js';
import * as v from 'valibot';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function createParentPage() {
  const iwpc = createWindowIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a signal.
  const [child, setChild] = createSignal<Peer<typeof childApi> | null>(null);
  const childState = createPeerState(child); // undefined until there is a peer
  const open = async () => {
    const peer = await iwpc()?.open('/child/', { remote: childApi });
    if (peer !== undefined) setChild(() => peer);
  };

  // A bus shared by every same-origin window that opens 'app-events'.
  const [theme, setTheme] = createSignal<'light' | 'dark'>('light');
  const bus = createBus(iwpc, 'app-events', events);
  createBusListener(bus, 'themeChanged', (params) => setTheme(params.theme));
  const goDark = () => bus()?.emit.themeChanged({ theme: 'dark' });

  return { childState, open, theme, goDark };
}
```

What to know:

- `createWindowIwpc` is not called `createIwpc` because that is the core function, with a different signature (`createIwpc(window, options)`).
- The instance is created in an effect, which the server builds of Solid do not run: the accessor returns `null` there and in the component body. In Solid 2 an effect runs at the next flush, so the instance appears a microtask after the component function returned.
- Options are plain objects read once (`createWindowIwpc` when the instance is created, `createParent` when it connects). They are not reactive.
- Solid 2 reads a function passed to a setter as an updater. Peers and buses are objects, but write `setChild(() => peer)` as above if you keep one in a signal and want to be independent of that.
- After the owner is disposed the accessors return `null`.
- When `name` or the instance changes, `createBus` closes the previous bus only once the accessor returns the new one (in Solid 2 that is after the flush), so no effect reads a closed bus.
- `createParent` never closes the connection when its owner is disposed: the connection belongs to the `Iwpc`. Use one `createWindowIwpc` per window and share its accessor through context.
- Not covered by the package's tests: rendering to the DOM (the tests run the primitives under `createRoot`, without JSX), hydration, and Solid 2's async features (`Loading` boundaries, transitions).

## Svelte

`@silurus/iwpc/svelte` has the same eight as stores (the store contract of `svelte/store`), for Svelte 4 and 5. `$store` works in components of both, runes mode included. Inputs may be a value or a store.

A store holds its resource while it has a subscriber: the first subscriber makes it, the last one leaving releases it. `$store` in a component subscribes for the life of the component, so stores can be created in a module and shared by the whole app.

| Function                                                   | Returns                                                                                                                                                                                                           |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `iwpcStore(options?)`                                      | A store of the window's `Iwpc`: created a microtask after the first subscriber arrives, disposed when the last one leaves; `null` otherwise and on the server.                                                    |
| `parentStore(iwpc, { remote, … })`                         | A store of `{ peer, state, error }`. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away. Subscribing keeps `iwpc` alive.          |
| `peerStateStore(peer)`                                     | A store of the peer's state (`undefined` while there is no peer). `peer` may be a store.                                                                                                                          |
| `busStore(iwpc, name, contract)`                           | A store of the `Bus` while subscribed and there is an instance, else `null`. `name` may be a store. Subscribing keeps `iwpc` alive.                                                                               |
| `onBus(bus, method, listener)`                             | Subscribes to one bus notification; returns the function that stops it. For `onMount(() => onBus(…))`.                                                                                                            |
| `childrenStore(iwpc)`                                      | A store of this window's connected children; `[]` without an instance.                                                                                                                                            |
| `windowTreeStore(iwpc, { interval?, timeout?, onError? })` | A store of `iwpc.tree()` while subscribed: `undefined` until the first answer, asked again when the children change and every `interval` ms if given. The options are read once: make a new store to change them. |
| `closeGuardStore(iwpc, guard)`                             | Adds a close guard while subscribed (`$guard` keeps it for the component's life); its value says whether it is added. `guard` is taken once and called at each request (read stores with `get()`).                |

<!-- example: svelte.ts -->

```ts
import { defineContract, implement } from '@silurus/iwpc';
import { busStore, iwpcStore, onBus, parentStore } from '@silurus/iwpc/svelte';
import { writable } from 'svelte/store';
import * as v from 'valibot';

import { childApi, parentApi } from './contract';

// The child page's stores, in a module. Creating them does nothing: the
// instance exists while a component (or anything else) subscribes.
export const lastLine = writable('');

export const iwpc = iwpcStore({
  serve: implement(childApi, {
    greet: ({ name }) => {
      lastLine.set(`greeted ${name}`);
      return `Hello, ${name}!`;
    }
  })
});

// { peer, state, error }; subscribing to it keeps `iwpc` alive.
export const parent = parentStore(iwpc, { remote: parentApi });

// A bus shared by every same-origin window that opens 'app-events'.
const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});
export const theme = writable<'light' | 'dark'>('light');
export const bus = busStore(iwpc, 'app-events', events);

// In a component: onMount(listenToTheme). It returns the unsubscribe.
export const listenToTheme = () =>
  onBus(bus, 'themeChanged', (params) => theme.set(params.theme));
```

In a component (Svelte 5 syntax; in Svelte 4 the handler is `on:click`):

```svelte
<script>
  import { onMount } from 'svelte';
  import { parent, lastLine, theme, listenToTheme } from './stores';

  onMount(listenToTheme);
</script>

<button
  disabled={$parent.state !== 'connected'}
  onclick={() => $parent.peer?.notify.log({ line: 'clicked' })}
>
  {$parent.state} {$lastLine} {$theme}
</button>
```

The parent side keeps the peer in a store of its own:

<!-- example: svelte-parent.ts -->

```ts
import type { Peer } from '@silurus/iwpc';
import { iwpcStore, peerStateStore } from '@silurus/iwpc/svelte';
import { get, writable } from 'svelte/store';

import { childApi } from './contract';

export const iwpc = iwpcStore();

// The parent opens windows from event handlers, so it keeps the peer in a
// store of its own.
export const child = writable<Peer<typeof childApi> | null>(null);
export const childState = peerStateStore(child); // undefined until there is a peer

// Call it from a click handler of a component that uses `$childState` (or
// `$iwpc`): that subscription is what keeps the instance alive.
export async function open() {
  const instance = get(iwpc);
  if (instance !== null) {
    child.set(await instance.open('/child/', { remote: childApi }));
  }
}
```

What to know:

- Stores, not runes. A library that uses runes has to be compiled by the Svelte compiler in the application that installs it, which this package cannot arrange; stores are plain JavaScript. In runes mode use `$store`, or `fromStore(store)` from `svelte/store` for an object with `.current`.
- Because the instance is created a microtask after the first subscriber, the first client render sees `null`, like the server render. A subscriber that leaves at once creates nothing: `get(iwpc)` on a store nobody else subscribes to returns `null`. Call `get` from code that runs while a component is subscribed (as `open` above does).
- A store's value is true whenever it is read: a `parentStore` read with no subscriber shows the state its peer has now. Subscribing to one whose peer closed in the meantime starts a new connection, so the subscriber sees `'connecting'` and then the new peer (`get(store)` subscribes for a moment, so it does the same).
- When the last subscriber leaves, the instance is disposed and its connections end. A later subscriber gets a new instance. If the instance must outlive individual components, subscribe to the store in the root component (`$iwpc` in the root layout).
- Options are plain objects read once per instance. They are not reactive.
- `parentStore` and `busStore` do not close the connection to the parent when they lose their subscribers: it belongs to the `Iwpc`. `busStore` closes its bus.
- Tested with compiled components on Svelte 5 only. On Svelte 4 the stores are tested against its `svelte/store` (`get`, `derived`, `writable`), not in compiled components. Hydration is not tested.

## Angular

`@silurus/iwpc/angular` has the same eight as functions for an injection context, for Angular 20 and later (tested on 22, zoneless). Inputs may be a value or a signal; outputs are signals. Call them where `inject()` works: a field initializer or constructor of a component, directive or service, or `runInInjectionContext`. Each ends with the `DestroyRef` of that context.

| Function                                                    | Returns                                                                                                                                                                                  |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `injectIwpc(options?)`                                      | A signal of the window's `Iwpc`: `null` at injection and on the server, the instance after the next render, disposed on destroy.                                                         |
| `injectParent(iwpc, { remote, … })`                         | `{ peer, state, error }`, each a signal. `state` is `'connecting'` before there is a peer and `'closed'` if connecting failed. Connects anew when the parent page goes away.             |
| `injectPeerState(peer)`                                     | A signal of the peer's state (`undefined` while there is no peer).                                                                                                                       |
| `injectBus(iwpc, name, contract)`                           | A signal of the `Bus` while there is an instance, else `null`. `name` may be a signal.                                                                                                   |
| `injectBusListener(bus, method, listener)`                  | Subscribes to one bus notification while the context lives.                                                                                                                              |
| `injectChildren(iwpc)`                                      | A signal of this window's connected children; `[]` without an instance.                                                                                                                  |
| `injectWindowTree(iwpc, { interval?, timeout?, onError? })` | A signal of `iwpc.tree()`: `undefined` until the first answer, asked again when the children change and every `interval` ms if given. The options may be a signal: a change starts anew. |
| `injectCloseGuard(iwpc, guard)`                             | Adds a close guard while the context lives. `guard` is taken once and called at each request, so it reads the signals' current values.                                                   |

<!-- example: angular.ts -->

```ts
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { implement } from '@silurus/iwpc';
import { injectIwpc, injectParent } from '@silurus/iwpc/angular';

import { childApi, parentApi } from './contract';

@Component({
  selector: 'app-child',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button [disabled]="parent.state() !== 'connected'" (click)="log()">
      {{ parent.state() }} {{ lastLine() }}
    </button>
  `
})
export class ChildComponent {
  readonly lastLine = signal('');

  // One per window: created after the first render, disposed with the
  // component.
  readonly iwpc = injectIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        this.lastLine.set(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc()` is the instance.
  // `peer`, `state` and `error` are signals.
  readonly parent = injectParent(this.iwpc, { remote: parentApi });

  log(): void {
    this.parent.peer()?.notify.log({ line: 'clicked' });
  }
}
```

<!-- example: angular-parent.ts -->

```ts
import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  injectBus,
  injectBusListener,
  injectIwpc,
  injectPeerState
} from '@silurus/iwpc/angular';
import * as v from 'valibot';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

@Component({
  selector: 'app-parent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button (click)="open()">
      {{ childState() === undefined ? 'Open child' : 'Child ' + childState() }}
    </button>
    <button (click)="goDark()">{{ theme() }}</button>
  `
})
export class ParentComponent {
  readonly iwpc = injectIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a signal.
  readonly child = signal<Peer<typeof childApi> | null>(null);
  readonly childState = injectPeerState(this.child); // undefined until there is a peer

  // A bus shared by every same-origin window that opens 'app-events'.
  readonly theme = signal<'light' | 'dark'>('light');
  readonly bus = injectBus(this.iwpc, 'app-events', events);

  constructor() {
    injectBusListener(this.bus, 'themeChanged', ({ theme }) =>
      this.theme.set(theme)
    );
  }

  async open(): Promise<void> {
    const iwpc = this.iwpc();
    if (iwpc !== null) {
      this.child.set(await iwpc.open('/child/', { remote: childApi }));
    }
  }

  goDark(): void {
    this.bus()?.emit.themeChanged({ theme: 'dark' });
  }
}
```

What to know:

- The entry has no decorators and no templates, so it is ordinary ESM and is not built with the Angular compiler or published in Angular Package Format. It imports `@angular/core` only.
- The instance is created in `afterNextRender`, which does not run on the server. That holds with an explicit `host` too: no binding creates an instance on a server. All five functions do nothing unless `PLATFORM_ID` is `'browser'`, so on a custom platform with another id they stay `null` / `'connecting'`. Called in a root-provided service, `injectIwpc` gives one instance for the application that is disposed when the application is destroyed.
- `injectBus` opens its bus in an effect, so its signal follows `iwpc` and `name` after the next change detection. `injectPeerState` and `injectParent` are computed and have no such delay.
- Options are plain objects read once (`injectIwpc` when the instance is created, `injectParent` when it connects). They are not reactive.
- `injectParent` never closes the connection when its context is destroyed: the connection belongs to the `Iwpc`.
- A `serve` handler or a bus listener runs from a message event. It should write signals; with zone.js and without signals, change detection depends on zone.js having patched that event, which the package's tests do not cover (they run zoneless).
- Not covered by the package's tests: Angular 20 and 21, zone.js applications, hydration (`provideClientHydration`), and ahead-of-time compiled applications (the tests use the JIT compiler).

## Testing

`@silurus/iwpc/testing` has `createMemoryTransportPair()`: two ends of an in-memory pipe, with asynchronous ordered delivery, structured cloning like a real port, and a control handle to hold, drop or delay messages. Connect them with `iwpc.connect(…, { role })` and test your handlers and contracts without a browser window or a popup. This example is run by the package's test suite:

<!-- example: testing.test.ts -->

```ts
import { createIwpc, defineContract, implement } from '@silurus/iwpc';
import { createMemoryTransportPair } from '@silurus/iwpc/testing';
import * as v from 'valibot';
import { expect, test } from 'vitest';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  }
});
const noApi = defineContract({});

test('a handler is called through the contract, validation included', async () => {
  // Two ends of an in-memory pipe: no windows, no timers to wait for.
  const [parentEnd, childEnd] = createMemoryTransportPair();

  const child = createIwpc(window, {
    serve: implement(api, { add: ({ a, b }) => a + b })
  });
  const parent = createIwpc(window);

  const [peer] = await Promise.all([
    parent.connect(parentEnd, { remote: api, role: 'parent' }),
    child.connect(childEnd, { remote: noApi, role: 'child' })
  ]);

  await expect(peer.call.add({ a: 1, b: 2 })).resolves.toBe(3);
  // The receiver validates: the handler never sees this.
  await expect(
    peer.call.add({ a: 1, b: 'two' as unknown as number })
  ).rejects.toMatchObject({ name: 'IwpcInvalidParamsError' });

  parent.dispose();
  child.dispose();
});
```

`createIwpc` takes a `Window` (happy-dom or jsdom is enough; it is only used for `pagehide` and, in window modes, `postMessage`).

## How the protocol is verified

The connection handshake, reloads, and the lifecycle of every call and handler are specified as a TLA+ model ([`packages/iwpc/spec/`](https://github.com/yukiyokotani/inter-window-procedure-call/tree/main/packages/iwpc/spec)) and checked with TLC: every call settles exactly once, a stale or duplicate response never settles another call, a closed peer is quiet, the handshake converges after any number of reloads, and cancelling is safe. Each property has a mutant (a deliberately broken variant of the model) that the check catches. The implementation's core is a pure `step(state, event) → [state, effects]` function, and a test explores it against the model state for state (the same state counts as TLC). The [model's README](https://github.com/yukiyokotani/inter-window-procedure-call/blob/main/packages/iwpc/spec/README.md) lists the properties, the assumptions and the protocol rules the model established. The model proves the state machine, not the browser: the real-browser handshake tests in `packages/iwpc/browser/` and the demo's Playwright suite cover the rest.

## Security notes

- **Origins are exact.** `open()` defaults to the URL's origin, `attach()` and `parent()` to the window's own origin; for anything else pass `origin: 'https://other.example'`. The parent accepts a `$/connect` only if `event.source` is the window it opened or attached _and_ `event.origin` matches; the child posts to its parent with that explicit `targetOrigin`. `'*'` and opaque (`'null'`) origins are refused with a `TypeError`, except for the explicit opt-in below.
- **Sandboxed iframes are an explicit opt-in.** A frame with `sandbox` but without `allow-same-origin` has an opaque origin: `event.origin` is `'null'` for every page in it, and `postMessage` can reach it only with `targetOrigin: '*'`. `attach(frame.contentWindow, { remote, sandboxed: true })` (`attach` takes the frame's `Window`, not the `<iframe>` element) accepts `$/connect` only from that frame's window (`event.source`) with origin `'null'`, answers with `'*'`, and serves only the first page that connects in the frame: if the frame navigates to another page, that page is ignored, and when the first page leaves the peer closes (`bye`). Inside the frame, `parent({ remote, origin: 'https://your-parent.example' })` must name the parent's origin. What this trusts: **the content of the frame.** No origin check can tell which page is in the frame, so the first page that loads in it and connects gets the session; load only content you trust with the procedures you serve it, and keep the frame's own navigation in mind (links inside it, and the sandbox's `allow-top-navigation*` and `allow-popups`). The session port is posted with `'*'` in answer to a `$/connect` that just came from the frame; if the frame navigates in the instant between the two, the port goes to the new page, but that page cannot use it: the session only starts once the page that asked proves a secret it sent with its `$/connect` to the parent's origin alone, and the pinned parent ignores any other page, even one that copies the first page's ids. A page outside the frame cannot connect: it is not the frame's window.
- **Window modes use a dedicated `MessagePort`.** After the handshake nobody else can read or inject messages into the session, and a reload gets a new port.
- **`noopener` mode is same-origin and not private.** The session runs on `BroadcastChannel`s, which every same-origin page can open. The channel names contain a random connection id and a per-session id, so a page has to learn them (the connection id is in the child's URL as `__iwpc` and in its tab's `sessionStorage`) before it can listen or inject messages. Treat every same-origin script as able to take part, as with any same-origin storage; do not use `noopener` mode for secrets that same-origin scripts must not see. A popup with an opener and a frame ignore `__iwpc` in their URL, so a link cannot move them off the window handshake and its origin check. The same goes for a bus: every same-origin window can open it.
- **Validate, then trust.** Handlers receive validated params only. A handler's return value is not validated before it is sent; the caller validates the result.
- Messages that are not JSON-RPC objects on the shared channels are ignored; a malformed message from a peer never throws into your code (it reaches `onProtocolError`).
- Errors thrown by a handler reach the caller as `IwpcRemoteError` with the error's `name` and `message`. Do not put secrets in error messages.
- **A peer cannot make you run unbounded work at once.** Each peer runs at most `maxConcurrentHandlers` handlers at a time (`createIwpc(window, { maxConcurrentHandlers })`, default 10 000); a request beyond that is answered at once with an error (the caller gets `IwpcRemoteError` named `TooManyRequests`) and its handler does not run. Requests that keep arriving still cost a little each (parsing, the answer), as any message does.

## Migrating from 0.2

0.3 is a rewrite with no backward compatibility with 0.2 and earlier. The concept is the same; the wire format, the API and the guarantees changed.

| 0.2                                                                                                | 0.3                                                                                                                                                  |
| -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new IwpcWindow(window, options)` + `initialize()`                                                 | `createIwpc(window, options)`: ready to use, no `initialize()` and no `ready`; connecting is `open()` / `parent()`.                                  |
| `useIwpcWindow(options)`                                                                           | `useIwpc(options)` from `@silurus/iwpc/react`.                                                                                                       |
| `useIwpcReady(iwpc)` (`'pending' \| 'ready' \| 'failed'`)                                          | `usePeerState(peer)` (`'connecting' \| 'connected' \| 'reconnecting' \| 'closed'`), or `useParent(…).state`.                                         |
| `iwpc.register(id, handler)` / `unregister(id)`                                                    | `serve: implement(contract, handlers)` when you create the window. Handlers are typed and validated; there is nothing to register later or race.     |
| `iwpc.open(url, { width, height, top, left })`                                                     | `iwpc.open(url, { remote, width, height, features })`, resolves with a `Peer<typeof remote>`.                                                        |
| `agent.invoke(id, args, { timeout, signal })`                                                      | `peer.call.method(params, { timeout, signal })`: typed from the contract. Fire-and-forget: `peer.notify.method(params)`.                             |
| `iwpc.parentIwpcWindow`                                                                            | `await iwpc.parent({ remote })` (or `useParent`).                                                                                                    |
| `transport: 'broadcastChannel'`                                                                    | `open(url, { noopener: true })`. The child side needs no option. `'postMessage'` is the default window mode and now ends in a dedicated MessagePort. |
| `channelName`                                                                                      | `open(url, { channel })` (noopener channel prefix) and the name passed to `iwpc.bus(name, contract)`.                                                |
| `iwpc.broadcast(id, args)`                                                                         | `iwpc.bus(name, contract).emit.method(params)` for any same-origin window, or a loop over your peers.                                                |
| `iwpc.dispose()` / `iwpc.close()`                                                                  | `iwpc.dispose()` (all peers and buses), `peer.close()` (one connection); `window.close()` is yours to call.                                          |
| `debug: true`                                                                                      | `onProtocolError` on `createIwpc` reports dropped messages; there is no verbose log.                                                                 |
| `IwpcProcedureNotFoundError`                                                                       | `IwpcMethodNotFoundError`.                                                                                                                           |
| `IwpcTimeoutError`, `IwpcAbortError`, `IwpcRemoteError`, `IwpcDisposedError`, `IwpcHandshakeError` | Same names. New: `IwpcConnectionLostError`, `IwpcInvalidParamsError`, `IwpcInvalidResultError`, `IwpcTransportError`, `IwpcProtocolError`.           |
| `IwpcWindowAgent`, window ids, `windowId`, `nanoid`                                                | Gone: a `Peer` is the handle, and ids are internal.                                                                                                  |
| Unvalidated `invoke<TArgs, TReturn>` type parameters                                               | A contract with Standard Schema schemas, validated by the receiver.                                                                                  |
| AbortSignal abandoned the local promise only                                                       | Aborting also cancels the remote handler (`ctx.signal`).                                                                                             |
| Child reload over `postMessage`: parent → child calls timed out                                    | The same `Peer` reconnects; in-flight calls reject with `IwpcConnectionLostError`.                                                                   |

Migrating a procedure usually means writing its contract entry and moving the handler into `implement`:

```text
// 0.2, for reference
iwpc.register<{ name: string }, string>('GREET', ({ name }) => `hello ${name}`);
const message = await agent.invoke<{ name: string }, string>('GREET', { name });
```

becomes `greet: { params: v.object({ name: v.string() }), result: v.string() }` in a shared contract, `implement(childApi, { greet: ({ name }) => … })` on the serving side, and `await child.call.greet({ name })` on the calling side (see the 30-second example).

## License

MIT
