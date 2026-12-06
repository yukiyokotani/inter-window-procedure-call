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
  connect/     handshake adapters: window (opener/iframe), broadcast
               (noopener), one custom transport; liveness (closed watch)
  peer.ts      imperative shell: runs effects, owns timers and promises
  iwpc.ts      createIwpc(): public entry (open / attach / connect / parent / bus)
  bus.ts       validated fire-and-forget broadcast over a shared channel
  errors.ts    error classes
  react/       hooks, published as the `@silurus/iwpc/react` subpath
  index.ts     the public surface of `@silurus/iwpc`
  testing.ts   `@silurus/iwpc/testing`: the in-memory transport for users' tests
```

Dependencies point downward only. `wire`, `contract`, `transport` and `core`
do not import each other, except that `core` imports `wire` types. Runtime
dependencies: none (ids come from `crypto.randomUUID`).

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
  is a random nonce created per page load; a `$/connect` id is
  `"<epoch>:c<attempt>"`, so it never equals a request id (R16). Ids are therefore unique across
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

Local rejections: `IwpcTimeoutError` (the call's timeout), `IwpcAbortError`
(its `signal`), `IwpcDisposedError` (the peer is closed), `IwpcConnectionLostError`
(the session ended, or the peer was not connected: R5), `IwpcInvalidResultError`
(the caller's result validation), and `IwpcTransportError` when the request
could not be sent (`Transport.send` threw, e.g. a payload that cannot be
cloned: the core's `sendFailed`, call error kind `transport`; the session stays
up).

Reserved methods use the `$/` prefix; user contracts may not define them.

| method      | kind         | direction       | purpose                                                                                     |
| ----------- | ------------ | --------------- | ------------------------------------------------------------------------------------------- |
| `$/connect` | request      | child → parent  | handshake; params `{ protocol: 1, epoch: string }`, result `{ protocol: 1, epoch: string }` |
| `$/cancel`  | notification | caller → callee | params `{ id }`; callee aborts the handler's `AbortSignal`                                  |
| `$/ping`    | request      | either          | liveness probe; result `null`                                                               |
| `$/bye`     | notification | either          | graceful close (sent on `pagehide` and `dispose`)                                           |

## Contract and validation

```ts
import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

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

A `BroadcastChannel` only receives what is posted after it exists, and the
parent may use the session as soon as it has replied. So the child opens the
session channel for an attempt when it first posts that attempt's `$/connect`
(it knows the name: the id is its own), keeps what arrives until the peer
opens it, and closes the channels of attempts it never opened (closing a
`BroadcastChannel` tells nobody).

**Shared paths.** Window `message` events and the handshake channel may carry
other traffic: only objects with `jsonrpc: '2.0'` reach the peer; everything
else is ignored without a protocol error. Each `connect/` adapter is small: it
filters by source and origin, hands raw data to the peer, and executes the
core's handshake effects (`sendHandshake`, the parent's `openTransport`).

**Protocol rules established by the model.** `packages/iwpc/spec/` is
authoritative; its README gives the counterexample behind each rule.

- **R1** A new session transport per accepted `$/connect` (a new
  `MessageChannel`, or a new `BroadcastChannel` named with the `$/connect` id).
  A channel shared across reloads delivers the old page's traffic into the new
  session.
- **R2** `step` acts on a session message only if it came from the current
  transport and the peer is `connected`; everything else is dropped. Events
  carry their transport.
- **R3** The child retries `$/connect` with the same id (`<epoch>:c<attempt>`)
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
  connected. A `$/connect` result received while connected (for any attempt,
  its current one included: a reloaded parent page may accept that id again)
  means the parent moved to another transport; the child ends its session and
  starts a new attempt with a new id.
- **R8** Every accepted `$/connect` ends the previous session: pending calls
  reject with `IwpcConnectionLostError`, handlers are aborted, the previous
  transport is closed before the new one opens.
- **R9** `$/bye` from the child puts the parent in `reconnecting`; `$/bye` from
  the parent closes the child.
- **R10** Reconnect is child-initiated. A child that loses its transport goes
  to `reconnecting` and starts a new attempt; a parent in `reconnecting` waits.
- **R11** A handler's signal aborts at most once; `$/cancel` for an unknown,
  finished or already-aborted id is a no-op.
- **R12** A callee runs each request id at most once per session: a request
  whose id it already ran (or is running) is dropped and reported
  (`duplicateRequestId`). It remembers the last 1024 ids of a session.
  `$/ping` is not remembered.
- **R13** Back/forward cache. `pagehide` with `persisted` suspends a peer: if
  connected it sends `$/bye` with `{ suspended: true }` and ends its session
  (calls reject with `IwpcConnectionLostError`, handlers are aborted); a
  handshaking child stops. `pageshow` with `persisted` resumes it: a child
  starts a new attempt with a new id, a parent waits. A child that receives a
  suspended `$/bye` starts a new attempt instead of closing.
- **R14** A pinned parent (sandboxed iframes) serves only the first child page
  it accepted: `$/connect` from another page is ignored, and that page's final
  `$/bye` closes the parent.
- **R15** A parent page that goes away (a reload included) ends its children's
  sessions for good: its final `$/bye` closes them (`bye`). The new page is a
  new peer and does not adopt children.
- **R16** `$/connect` ids and request ids are disjoint: over `iwpc.connect`
  the handshake and the session share one transport, and the child tells a
  `$/connect` result from a response by its id.
- **R17** A call that times out sends `$/cancel`, as an aborted one does: the
  callee's handler is aborted instead of running until the session ends.
- **R18** A heartbeat timeout sends `$/bye` with `{ suspended: true }` on the
  session it ends. The other side may only be slow (a long task, a throttled
  page) and still connected; it ends the session too and the pair
  reconnects, also when the heartbeat runs on one side only (#35).
- **R19** A child that is _reconnecting_ starts a new attempt (new id) when
  its handshake timer fires, instead of closing; only the first connection
  fails with `IwpcHandshakeError`. `maxAttempts` (unbounded by default) still
  applies. A parent that was unresponsive for longer than the handshake
  timeout is found again once it runs (#37).

**Reload.** A reloaded child has a new `epoch` and sends `$/connect` again.
The parent keeps the same `Peer` object, rejects every pending outbound call
with `IwpcConnectionLostError`, aborts every in-flight inbound handler, and
switches to the new transport/epoch. `Peer` identity is stable across reloads.

**Parent reload.** A parent page that reloads or navigates away sends a final
`$/bye` on `pagehide` and its children close (reason `bye`, R15). Nothing
adopts them: the new page has new procedures, state and epoch, and
re-attaching silently would answer the child's old calls with a different
page. A child page that wants the new parent calls `parent()` again once its
peer has closed; the new page re-attaches the window (a named `open()` target
or the same iframe). If the `$/bye` is lost, the child heals onto whatever the
new page accepts (R7), and otherwise finds out through the heartbeat or its
call timeouts.

**Several children.** The peers of one `createIwpc` share no protocol state
(each has its own state, epoch, transports, timers, calls and handlers); they
share `serve`, whose handlers tell callers apart by `ctx.peer`. Each
parent–child pair is therefore the modelled system on its own
(`src/isolation.test.ts` checks it differentially).

**Liveness.** `$/bye` on `pagehide`/`dispose`; the parent also polls
`childWindow.closed` (every 250 ms) when it has a reference (`open()` without
`noopener`, `attach()`), and then closes the peer for good (close reason
`windowClosed`: the session counts as lost, pending calls reject with
`IwpcConnectionLostError`). Optional `$/ping` heartbeat
(`heartbeat: { interval, timeout }`): a ping goes out every `interval` unless
one is unanswered; the session is lost when no valid answer (exactly `null`)
came for `timeout`, counted from the session start and from the last valid
answer. `timeout` must therefore exceed `interval` (`RangeError` otherwise); a
slow answer can end a healthy session, which the model allows: the side that
gives up says so with a suspended `$/bye`, and both reconnect (R18). The shell
lets the timeout count only once a ping has gone unanswered for
`timeout - interval`, and lets a timeout that fires late (the page was
throttled, frozen or busy) wait once more so that answers queued behind it
are read first (#36); both are a timer firing late, which the model allows.
Regardless of
how a peer disappears, every call ends through its own timeout at the latest
(default 30 s).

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

`peer.ts` is the only code that performs effects. `src/core/README.md` lists
what it must guarantee for the model's proof to carry over (one event at a
time with effects in order, events tagged with their transport, timer
semantics, one `handlerSettled` per handler, offered transports dropped
without closing, unsendable payloads); `peer.ts` marks each with a comment
where it is enforced, and `peer.test.ts` tests each. Events fed while a step's
effects run (a listener or handler calling back synchronously) wait in a queue.
A handler whose signal is aborted is answered at once (`-32001` after
`$/cancel`, nothing after a session end), whatever it does later.
This split exists so that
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
  transports for one peer; a reload converges to the new epoch; a heartbeat
  on one side only brings both sides back (R18), and a reconnecting child
  does not give up on its own (R19).
- **CancelIsSafe** — a cancelled call's later response is ignored; a handler's
  signal aborts at most once; cancelling an unknown/finished id is a no-op.
- **AnswerOnce**, **RunOnce** — a callee answers each request at most once
  and runs at most one handler for it, also when a request is delivered twice.
- **SuspendIsQuiet** — a page in the back/forward cache holds no session.
- **PinnedToFirstPage** — a pinned parent only ever serves the first child
  page it accepted.
- **GiveUpReachesHandler** (liveness) — once a caller gives up on a call
  (timeout or abort), the callee's handler for it is eventually aborted,
  when no message is lost.
- **IdSpaces** — no call of a child page has the id of one of its
  `$/connect` attempts.

## Public API

Written from the caller's code first (the counter demo's parent and child,
an iframe embed, a custom transport). Each piece of state has one owner:
`createIwpc` owns what the window serves, a `Peer` owns one connection.

```ts
// parent page
const iwpc = createIwpc(window, {
  serve: implement(parentApi, {
    increment: ({ by }, ctx) => (count += by) // ctx.signal, ctx.peer
  }),
  timeout: 5_000, // default call timeout (30 s)
  onProtocolError: (error) => console.warn(error.reason, error)
});
const child = await iwpc.open('/child/', { remote: childApi, width: 520, height: 540 });
const n = await child.call.read(); // typed from childApi
await child.call.add({ a: 1, b: 2 }, { timeout: 1_000, signal });
child.notify.reset();
child.state; // 'connecting' | 'connected' | 'reconnecting' | 'closed'
child.onStateChange((state, reason) => render(state, reason));
child.close();

// noopener popup (BroadcastChannel, same origin)
await iwpc.open('/child/', { remote: childApi, noopener: true });

// iframe, possibly cross-origin; custom transport
const frame = await iwpc.attach(iframe.contentWindow, { remote: childApi, origin: 'https://embed.example' });
const worker = await iwpc.connect(transport, { remote: workerApi, role: 'parent' });

// child page (popup, noopener popup or iframe: found automatically)
const iwpc = createIwpc(window, { serve: implement(childApi, handlers) });
const parent = await iwpc.parent({ remote: parentApi }); // cross-origin: { origin }

// broadcast to every same-origin window on a named bus (validated notifications)
const bus = iwpc.bus('app-events', eventsContract);
bus.emit.counterChanged({ value: 3 });
const off = bus.on.counterChanged(({ value }) => { … });

iwpc.dispose(); // also on pagehide: $/bye to every peer
```

- `open`, `attach`, `connect` and `parent` resolve with the `Peer` once it is
  connected and reject with `IwpcHandshakeError` when it does not connect
  (timeout, window could not be opened, window closed first), `IwpcAbortError`
  when their `signal` aborts first, `IwpcDisposedError` after `dispose()`.
  The `Peer` object stays the same across reloads of the other window.
- **`serve`** is one implementation for every peer of the window: a window
  offers one API, whoever connects. A handler learns which peer called from
  `ctx.peer` (a `CallerPeer`: `state` and `close()`; compare it with the
  peers you hold). `ctx.signal` aborts on `$/cancel` or when the session ends
  (for notifications: when the session ends).
- **`open(url, options)`** calls `window.open` synchronously (call it from a
  user gesture). Options: `remote`, `width`, `height`, `features`, `target`,
  `noopener`, `channel` (noopener channel prefix, default `iwpc`), `origin`
  (default: the URL's), and the common `timeout`, `handshakeTimeout`,
  `heartbeat`, `signal`.
- **Origins** are exact (`https://example.com`); `'*'` and opaque (`'null'`)
  origins are refused with `TypeError`. `attach()` and `parent()` default to
  the window's own origin, so cross-origin use must name the other side.
- **`parent()`** picks the `noopener` channel named in the URL
  (`__iwpc`), else `window.opener`, else `window.parent`. It is memoized:
  one connection to the parent per page (two would heal each other away,
  R7). One `createIwpc` per window.
- **`connect(transport, { remote, role })`**: the handshake and the session
  share the one transport; `role` says which end sends `$/connect`. One
  transport carries one session: the child makes a single attempt, the
  parent answers only the first `$/connect` id (a later one is answered
  "method not found" on the session), and when the transport closes the peer
  closes (`transportClosed`).
- **Page lifecycle.** `pagehide` without `persisted` disposes the instance
  (every peer says `$/bye`). With `persisted` (the back/forward cache) the
  instance suspends its peers (R13) and buses (a bus closes its channel; it
  opens a new one on `pageshow`, so nothing emitted meanwhile is dispatched)
  and resumes them on `pageshow` with `persisted`. A `connect()` peer whose
  session ends that way closes (`transportClosed`).
- **`parent()`** returns the same promise while its connection is live; once
  its handshake failed or its peer closed it starts a new peer (new epoch).
- **One peer per window.** `open()` / `attach()` reject with
  `IwpcHandshakeError` for a window that already has a live peer of the
  instance.
- **One live page per `noopener` connection** (#39). The model has one live
  child page per connection; in window mode the window reference makes that
  so. A `noopener` connection id is in the child's URL, so a duplicated tab
  (or the URL opened twice) is a second live page on the same handshake
  channel, and each would heal the other away (R7) for as long as both are
  open. `parent()` holds a Web Lock named after the handshake channel for as
  long as its peer is live, released while the page is in the back/forward
  cache and taken again on `pageshow` (the peer closes if another page took
  it meanwhile). A page that cannot take it gets `IwpcHandshakeError` and
  sends nothing. Without Web Locks (an insecure context) nothing is enforced.
- **`attach(frame.contentWindow, { sandboxed: true })`** (opaque-origin frames): accepts
  `$/connect` from `event.source === frame.contentWindow` with `event.origin === 'null'`,
  posts with `targetOrigin` `'*'`, and pins the peer to the first child
  page (R14). The child must pass the parent's origin to `parent()` (a
  `TypeError` otherwise). The threat model is in the package README's
  security notes: it trusts the frame's content, whichever page that is.
- **Close reasons** (`onStateChange`'s second argument with `closed`):
  `disposed`, `bye` (child: the parent page left; pinned parent: its child
  page left), `handshakeTimeout`,
  `attemptsExhausted`, `windowClosed`, `transportClosed`.
- **`onProtocolError`** receives an `IwpcProtocolError` for everything that
  was dropped: invalid or unexpected messages (the core's reasons),
  `unknownNotification`, `invalidNotificationParams`, and `unsendable` (a
  notification whose payload could not be sent).
- **Bus.** The contract may hold notifications only (`TypeError` otherwise,
  and a type error). Channel `iwpc-bus:<name>`. `emit.*` throws
  `IwpcTransportError` synchronously for a payload that cannot be cloned and
  `IwpcDisposedError` after `close()`. A bus does not receive its own emits;
  another bus of the same name in the same window does. Guarantees (checked on
  every interleaving by `src/bus.model.test.ts`): every listener of another
  open bus of the name gets a valid message at most once; nothing reaches the
  sender; nothing is dispatched or reported after `close()`, also when a
  validation was in flight; only payloads that pass the schema reach listeners
  (as the schema's output), the rest go to `onProtocolError` as
  `invalidNotificationParams`. There is no ordering across senders, and a bus
  that was not open when a message was posted never sees it.

Errors all extend `IwpcError`: `IwpcTimeoutError`, `IwpcAbortError`,
`IwpcDisposedError`, `IwpcConnectionLostError`, `IwpcHandshakeError`,
`IwpcMethodNotFoundError`, `IwpcInvalidParamsError`, `IwpcInvalidResultError`,
`IwpcRemoteError`, `IwpcProtocolError`, `IwpcTransportError`. Errors from the
other window are rebuilt from the JSON-RPC error object (table above):
`IwpcRemoteError` carries `code`, `data` and `remoteName` (`data.name`), the
validation errors carry plain `issues`; never a remote stack.

Aborting a call, or its timeout, sends `$/cancel`, so the remote handler's
`ctx.signal` fires — unlike 0.x, where abort only abandoned the local promise
(R17).

Defaults: call timeout 30 s, handshake timeout 10 s, `$/connect` retry every
100 ms, `closed` poll every 250 ms.

### Departures from the first sketch

- `open()` takes `features`, `target`, `noopener`, `channel` and `origin`
  besides `width` / `height`: callers need `noopener` and cross-origin popups,
  and the rest is what `window.open` already knows.
- `connect()` needs `role`: a bare transport is symmetric, and the core needs
  to know which end initiates.
- `onStateChange` passes the close reason; `createIwpc` takes
  `onProtocolError`, `timeout` and `handshakeTimeout`; every connection takes a
  `signal` that cancels the handshake.
- Handlers get `ctx.peer`.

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
  a rejected call (`IwpcTransportError`, the core's `sendFailed`). A handler's
  result is checked with `structuredClone` before it is answered, so the one
  response is always sendable; an uncloneable result is answered `-32000`
  with `data.name = 'DataCloneError'`.
- `wire`'s `ParseFailure.request` says whether the invalid message had a
  `method`; the core's `Inbound.request` is taken from it.
- An `onClose` listener added after close fires once, asynchronously.
- A `BroadcastChannel` transport never learns that its peer closed. Liveness
  for `noopener` windows comes only from `$/bye`, heartbeat and call timeouts.

## Tooling

pnpm workspaces only (no Turborepo, no shared config packages): one root
Oxlint (type-aware) and Oxfmt config, one root `tsconfig.base.json`, tsdown for
the library build, vitest for tests, and `publint` + `@arethetypeswrong/cli` on the packed
library in CI.

## React hooks

`@silurus/iwpc/react` (`src/react/`, `react` an optional peer dependency; the
main entry never imports it). Written for React 19 and safe under StrictMode,
in SSR and after unmount:

- `useIwpc(options?)` creates the window's `Iwpc` and disposes it on unmount.
  The resource is held by a `useSyncExternalStore` store that creates it on
  the first subscribe and releases it on the last unsubscribe, so StrictMode's
  mount → unmount → mount disposes the first instance and creates a second, no
  state is set in an effect, and render never sees a disposed instance. `null`
  on the server and in the first render.
- `useParent(iwpc, options)` → `{ peer, state, error }` over `iwpc.parent()`
  (memoized, so StrictMode and re-renders are harmless).
- `usePeerState(peer)` follows `onStateChange` (`undefined` without a peer).
- `useBus` / `useBusListener` wrap `iwpc.bus()`.

The hooks never close a peer on their own unmount: a connection belongs to the
`Iwpc` of the window.

## Public entry points

`@silurus/iwpc` (`createIwpc`, contracts, `messagePortTransport`,
`broadcastChannelTransport`, error classes, types), `@silurus/iwpc/react`,
`@silurus/iwpc/testing` (`createMemoryTransportPair` and its types). Not
exported: `core`, the wire parser, the `connect/` adapters, `validate`.

## Non-goals for v1

- JSON-RPC batches.
- Pluggable wire protocols.
- Streaming / subscriptions with back-pressure.
- First-class transferables in contract values (a custom transport can add it).

## Conventions

- TypeScript strict; no `any`; no non-null assertions in library code.
- Tests are vitest, colocated as `*.test.ts`, and assert observable behaviour.
- The 0.x code (`iwpc-window`, `topic`, `react-hooks`) is gone; `src/index.ts`
  is the v1 surface. Every code sample in the READMEs is a file in
  `packages/iwpc/examples/`, type-checked and compared with the README by a test.
