# @silurus/iwpc v1 — design

Ground-up rewrite. The concept is unchanged: type-safe RPC between browser
windows, tabs, popups and iframes. No backward compatibility with 0.x.

Three decisions drive the rewrite:

1. **The protocol state machine is formally verified before it is implemented.**
   A TLA+ model in `packages/iwpc/spec/` is the source of truth for connection
   and call lifecycles. The implementation mirrors it as a pure transition
   function so that model and code can be compared line by line.
2. **The wire format is JSON-RPC 2.0, fixed.** The pluggable point is the
   _transport_ (how messages travel), not the protocol.
3. **Every value that crosses a window boundary is validated** against a
   user-supplied [Standard Schema](https://standardschema.dev) (zod, valibot,
   arktype, …). A contract is mandatory; there is no unvalidated path.

## Layers

```
packages/iwpc/src/
  wire/        JSON-RPC 2.0 message types, total parser, builders, error codes
  contract/    defineContract, Standard Schema types + validate, type inference
  transport/   Transport interface; MessagePort, BroadcastChannel, in-memory
  core/        pure peer state machine: step(state, event) -> [state, effects]
  connect/     handshakes that produce a Transport (opener/iframe, broadcast)
  peer.ts      imperative shell: runs effects, owns timers and promises
  iwpc.ts      createIwpc(): public entry (open / attach / parent / bus)
  bus.ts       validated fire-and-forget broadcast over a shared channel
  errors.ts    error classes
  react/       hooks, published as the `@silurus/iwpc/react` subpath
```

Dependencies point downward only. `wire`, `contract`, `transport` and `core`
do not import each other, except that `core` imports `wire` types. Runtime
dependencies: none (`nanoid` is dropped in favour of `crypto.randomUUID`).

Guards live at the boundary (`wire` parser, `contract` validation). Code
behind them trusts its types.

## Wire: JSON-RPC 2.0

```ts
type JsonRpcId = string | number;
type JsonRpcRequest = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: JsonRpcParams;
};
type JsonRpcNotification = {
  jsonrpc: '2.0';
  method: string;
  params?: JsonRpcParams;
};
type JsonRpcSuccess = { jsonrpc: '2.0'; id: JsonRpcId; result: unknown };
type JsonRpcFailure = {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
};
type JsonRpcErrorObject = { code: number; message: string; data?: unknown };
type JsonRpcParams = readonly unknown[] | { readonly [key: string]: unknown };
type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccess
  | JsonRpcFailure;
```

- `parseMessage(data: unknown)` is total: it returns a discriminated result
  and never throws, whatever the input (cyclic objects, proxies with throwing
  getters, `null`, huge arrays). It reads each property at most once.
- Messages travel as structured-clone values, not JSON strings. The _shape_ is
  JSON-RPC 2.0; payload values may be anything structured clone allows.
- `params`, when present, is an object or an array (as the spec requires).
  A procedure whose input is `void` omits `params`.
- Batches are not supported: an array message is answered with
  `-32600 Invalid Request` (`id: null`).
- Ids this library generates are strings `"<epoch>:<counter>"`, where `epoch`
  is a random nonce created per page load. Ids are therefore unique across
  reloads and a stale response can never match a new call. Inbound ids may be
  any string or finite number.

Error codes:

| code   | meaning                                        | local error class                         |
| ------ | ---------------------------------------------- | ----------------------------------------- |
| -32700 | parse error                                    | `IwpcProtocolError`                       |
| -32600 | invalid request                                | `IwpcProtocolError`                       |
| -32601 | method not found                               | `IwpcMethodNotFoundError`                 |
| -32602 | invalid params (`data.issues` = schema issues) | `IwpcInvalidParamsError`                  |
| -32603 | internal error                                 | `IwpcRemoteError`                         |
| -32000 | handler threw (`data.name` = error name)       | `IwpcRemoteError`                         |
| -32001 | request cancelled by caller                    | (never surfaced; caller already rejected) |

Reserved methods use the `$/` prefix; user contracts may not define them.

| method      | kind         | direction       | purpose                                                                                     |
| ----------- | ------------ | --------------- | ------------------------------------------------------------------------------------------- |
| `$/connect` | request      | child → parent  | handshake; params `{ protocol: 1, epoch: string }`, result `{ protocol: 1, epoch: string }` |
| `$/cancel`  | notification | caller → callee | params `{ id }`; callee aborts the handler's `AbortSignal`                                  |
| `$/ping`    | request      | either          | liveness probe; result `null`                                                               |
| `$/bye`     | notification | either          | graceful close (sent on `pagehide` and `dispose`)                                           |

## Contract and validation

```ts
import * as v from 'valibot';
import { defineContract } from '@silurus/iwpc';

export const childApi = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  ping: { result: v.literal('pong') }, // no params
  log: { params: v.object({ line: v.string() }) } // no result => notification
});
```

- A procedure with `result` is a request; one without is a notification.
- Schemas are anything implementing `StandardSchemaV1`. The interface types
  are vendored into `contract/standardSchema.ts` (types only, no dependency).
- `params` schemas are constrained at the type level so their _input_ type is
  an object or array (JSON-RPC by-name / by-position params).
- **The receiver validates.** The callee validates `params` before the handler
  runs and the handler receives the schema's _output_ type. The caller
  validates `result` and receives the schema's output type. The sender passes
  the schema's _input_ type and does not validate.
  - Invalid params → callee replies `-32602`; caller rejects with
    `IwpcInvalidParamsError` carrying the issues.
  - Invalid result → caller rejects with `IwpcInvalidResultError`.
  - Invalid notification params → dropped; reported through `onProtocolError`.
- Schema validation may be async (`validate` may return a promise).
- A schema that throws is treated as a failed validation, never as a crash.

## Transport

```ts
interface Transport {
  send(message: unknown, transfer?: Transferable[]): void; // throws IwpcTransportError when closed
  onMessage(listener: (data: unknown) => void): () => void;
  onClose(listener: () => void): () => void; // fires at most once
  close(): void; // idempotent
  readonly closed: boolean;
}
```

A transport is a point-to-point duplex of structured-clone values. It knows
nothing about JSON-RPC. Built in:

- `messagePortTransport(port)` — default. One dedicated `MessageChannel` per
  connection; nobody else can observe the traffic; works cross-origin.
- `broadcastChannelTransport(name)` — one `BroadcastChannel` per **session**
  (per accepted `$/connect`, rule R1), named
  `<channelName>:<connectionId>:<$/connect id>`. Same-origin only. Used when
  the child is opened with `noopener` and no window reference exists.
- `createMemoryTransportPair()` — for tests; delivery is asynchronous
  (microtask) and ordered, and can be made to drop or delay messages.

Users can pass their own `Transport` to `iwpc.connect(transport, …)`.

## Connection

Roles: the **parent** opened or embeds the **child**. The child always
initiates, because only the child knows when its own page is ready.

**Window handshake (default).** The child posts a `$/connect` request to
`window.opener` (or `window.parent` in an iframe) with an explicit
`targetOrigin`. The parent accepts it only if `event.source` is the window it
opened / attached and `event.origin` is the allowed origin. The parent replies
with the `$/connect` result and transfers one end of a new `MessageChannel`.
All later traffic uses the port.

**Broadcast handshake (`noopener`).** The parent generates a connection id and
adds it to the child URL as the `__iwpc` query parameter. Both sides open the
handshake channel `<channelName>:<connectionId>`, which carries only
`$/connect` and its result. Each accepted `$/connect` gets its own session
channel (R1).

**Protocol rules established by the model.** `packages/iwpc/spec/` is
authoritative; its README gives the counterexample behind each rule.

- **R1** A new session transport per accepted `$/connect` (a new
  `MessageChannel`, or a new `BroadcastChannel` named with the `$/connect` id).
  A channel shared across reloads delivers the old page's traffic into the new
  session.
- **R2** `step` acts on a session message only if it came from the current
  transport and the peer is `connected`; everything else is dropped. Events
  carry their transport.
- **R3** The child retries `$/connect` with the same id (`<epoch>:<attempt>`)
  until a result arrives or its handshake timer fires. The parent ignores a
  `$/connect` whose id is the one it accepted last.
- **R4** The parent has a handshake timeout too; `open()` / `attach()` reject
  with `IwpcHandshakeError`.
- **R5** A call made while not `connected` rejects at once
  (`IwpcConnectionLostError`, or `IwpcDisposedError` when closed). Nothing is
  queued.
- **R6** A callee sends exactly one response per request, when the handler
  settles (`-32001` if it was cancelled). `$/cancel` itself sends nothing; a
  handler aborted because its session ended sends nothing.
- **R7** Healing: the child keeps listening on the handshake path while
  connected. A `$/connect` result that is not for its current attempt means
  the parent moved to another transport; the child ends its session and starts
  a new attempt with a new id.
- **R8** Every accepted `$/connect` ends the previous session: pending calls
  reject with `IwpcConnectionLostError`, handlers are aborted, the previous
  transport is closed before the new one opens.
- **R9** `$/bye` from the child puts the parent in `reconnecting`; `$/bye` from
  the parent closes the child.
- **R10** Reconnect is child-initiated. A child that loses its transport goes
  to `reconnecting` and starts a new attempt; a parent in `reconnecting` waits.
- **R11** A handler's signal aborts at most once; `$/cancel` for an unknown,
  finished or already-aborted id is a no-op.

**Reload.** A reloaded child has a new `epoch` and sends `$/connect` again.
The parent keeps the same `Peer` object, rejects every pending outbound call
with `IwpcConnectionLostError`, aborts every in-flight inbound handler, and
switches to the new transport/epoch. `Peer` identity is stable across reloads.

**Liveness.** `$/bye` on `pagehide`/`dispose`; the parent also watches
`childWindow.closed` when it has a reference; optional `$/ping` heartbeat
(`heartbeat: { interval, timeout }`). Regardless of how a peer disappears,
every call ends through its own timeout at the latest.

Peer states: `connecting → connected ⇄ reconnecting → closed`
(`closed` is terminal and reachable from every state).

## Core state machine

`core/` holds a pure function:

```ts
function step(
  state: PeerState,
  event: PeerEvent
): readonly [PeerState, readonly PeerEffect[]];
```

Events: user actions (call, notify, cancel/abort, dispose), inbound messages
(already parsed), timer expiries, transport open/close, validation results.
Effects: send message, start/clear timer, settle call (resolve/reject), start
handler, abort handler, report protocol error, change observable state.

`peer.ts` is the only code that performs effects. This split exists so that
(a) each TLA+ action maps to one `step` branch, and (b) the invariants can be
re-checked on the real code with model-based property tests (fast-check)
driving random event sequences.

Properties the model must establish (the verification work refines these):

- **SettleOnce** — every call settles exactly once, under every interleaving
  of response, timeout, abort, dispose, transport close and reload.
- **NoStaleDelivery** — a response only settles the call that issued its id in
  the current epoch; late, duplicate and cross-epoch responses are ignored.
- **EventualSettle** (liveness) — every call eventually settles, even if the
  peer vanishes silently or messages are lost.
- **ClosedIsQuiet** — after `closed`: nothing is sent, no handler starts, no
  call is pending, no timer is armed.
- **HandshakeConverges** — both sides reach `connected` in the same epoch or
  the initiator fails; duplicate/late `$/connect` never yields two live
  transports for one peer; a reload converges to the new epoch.
- **CancelIsSafe** — a cancelled call's later response is ignored; a handler's
  signal aborts at most once; cancelling an unknown/finished id is a no-op.

## Public API (shape)

```ts
// parent
const iwpc = createIwpc(window, {
  serve: implement(parentApi, { /* handlers: (params, ctx) => result; ctx.signal */ })
});
const child = await iwpc.open('/child', { remote: childApi, width: 800, height: 600 });
const sum = await child.call.add({ a: 1, b: 2 }, { timeout: 5_000, signal });
child.notify.log({ line: 'hi' });
child.state;                       // 'connecting' | 'connected' | 'reconnecting' | 'closed'
child.onStateChange(listener);
child.close();

// iframe / custom
const frame = await iwpc.attach(iframe.contentWindow, { remote: childApi, origin });
const peer  = await iwpc.connect(customTransport, { remote: childApi });

// child
const iwpc = createIwpc(window, { serve: implement(childApi, handlers) });
const parent = await iwpc.parent({ remote: parentApi });

// broadcast to every window on a named channel (validated notifications)
const bus = iwpc.bus('app-events', eventsContract);
bus.emit.counterChanged({ value: 3 });
bus.on.counterChanged(({ value }) => { … });
```

Errors all extend `IwpcError`: `IwpcTimeoutError`, `IwpcAbortError`,
`IwpcDisposedError`, `IwpcConnectionLostError`, `IwpcHandshakeError`,
`IwpcMethodNotFoundError`, `IwpcInvalidParamsError`, `IwpcInvalidResultError`,
`IwpcRemoteError`, `IwpcProtocolError`, `IwpcTransportError`.

Aborting a call sends `$/cancel`, so the remote handler's `ctx.signal` fires —
unlike 0.x, where abort only abandoned the local promise.

## Rules settled while building wire / contract / transport

- Only an invalid **request** (a parse failure that has a `method`) is answered
  with `-32600`. An invalid response-shaped message is never answered —
  otherwise two peers could reply to each other's errors forever. It goes to
  `onProtocolError`.
- A failure with `id: null` settles no call; it goes to `onProtocolError`.
- `-32700` is a constant only: messages are structured-clone values and are
  never parsed from text.
- `$/ping`'s result must be exactly `null`; `core` checks it.
- Handlers always have the signature `(params, ctx)`; a procedure without
  `params` receives `undefined`.
- Handler lookup uses own properties only (`Object.hasOwn`), never `in`.
- A handler's return value is not validated before sending; the caller's
  result validation is the guard.
- Validation issues sent to the other window are plain `{ message, path? }`
  data and may include the schema's own message text.
- `Transport.send` throws `IwpcTransportError` for a non-cloneable payload on
  every transport and the transport stays open; the peer layer turns that into
  a rejected call.
- An `onClose` listener added after close fires once, asynchronously.
- A `BroadcastChannel` transport never learns that its peer closed. Liveness
  for `noopener` windows comes only from `$/bye`, heartbeat and call timeouts.

## Tooling

pnpm workspaces only (no Turborepo, no shared config packages): one root
Oxlint (type-aware) and Oxfmt config, one root `tsconfig.base.json`, tsdown for
the library build, vitest for tests, and `publint` + `@arethetypeswrong/cli` on the packed
library in CI.

## Non-goals for v1

- JSON-RPC batches.
- Pluggable wire protocols.
- Streaming / subscriptions with back-pressure.
- First-class transferables in contract values (a custom transport can add it).

## Conventions

- TypeScript strict; no `any`; no non-null assertions in library code.
- Tests are vitest, colocated as `*.test.ts`, and assert observable behaviour.
- During the rewrite the old code (`src/iwpc-window`, `src/topic`,
  `src/react-hooks`) stays in place and keeps building. New modules are added
  beside it; the final wave switches `src/index.ts` and deletes the old code.
