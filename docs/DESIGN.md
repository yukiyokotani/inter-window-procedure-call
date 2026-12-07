# @silurus/iwpc — design

Ground-up rewrite. The concept is unchanged: type-safe RPC between browser
windows, tabs, popups and iframes. No backward compatibility with 0.2 and earlier.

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
  binding/     what the framework bindings share: no framework import, not
               an entry point
  react/       hooks, published as the `@silurus/iwpc/react` subpath
  vue/         composables: `@silurus/iwpc/vue`
  solid/       primitives: `@silurus/iwpc/solid`
  svelte/      stores: `@silurus/iwpc/svelte`
  angular/     signal functions: `@silurus/iwpc/angular`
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
  getters, `null`, huge arrays). It reads own properties only, through
  their descriptors, and each key at most once: a key on the prototype
  chain is absent, and a message with both `result` and `error`, or with
  neither, is invalid whatever the values are.
- Messages travel as structured-clone values, not JSON strings. The _shape_ is
  JSON-RPC 2.0; payload values may be anything structured clone allows.
- `params`, when present, is an object or an array (as the spec requires).
  A procedure whose input is `void` omits `params`. A handler that returns
  nothing answers `result: null` (the member is required, and JSON drops an
  `undefined` one); the caller reads `null` as `undefined` when the result
  schema refuses `null` and takes `undefined` (`void`) (#40).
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
| `$/ready`   | notification | child → parent  | the child's first message on the session transport a `$/connect` result offered (R20)       |
| `$/cancel`  | notification | caller → callee | params `{ id }`; callee aborts the handler's `AbortSignal`                                  |
| `$/ping`    | request      | either          | liveness probe; result `null`                                                               |
| `$/bye`     | notification | either          | graceful close (sent on `pagehide` and `dispose`)                                           |
| `$/tree`    | notification | either          | a window-tree message (see "Window tree"); params `{ op, req }`, `close` adds `forced`      |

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
- Schema validation may be async (`validate` may return a promise). A call
  whose result is being validated is still pending in the shell (`step` has
  settled it): its deadline, its `signal`, a suspend and the peer's close
  end it, with the error a pending call gets (`IwpcConnectionLostError`
  unless this side disposed it; #50, #82 finding 13).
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
All later traffic uses the port. The child's first message on it is
`$/ready`; the parent counts as connected (and `open()` / `attach()` /
`connect()` resolve) only once that arrives (R20).

The result goes to whatever page the child window shows when it arrives,
which may be a page the window navigated to after posting `$/connect` (and
for a sandboxed frame it is posted with `'*'`). So each child page makes a
random secret and posts every `$/connect` wrapped as
`{ "iwpc:connect": <request>, "secret": <secret> }`, to the parent's origin
only. The first message the child sends on the port is
`{ "iwpc:proof": <secret> }`. Until that proof arrives, the parent's end of
the session delivers nothing and sends nothing (it queues); anything else
first, or no proof within 10 s, closes that session transport, which the
core sees as the model's `TransportClosed`. A pinned parent (R14) also pins
the first page's secret: a `$/connect` with another secret is dropped
before the core sees it, so a page that learned the first page's epoch from
a result cannot pass for it (#82, finding 7). An unwrapped `$/connect` is
not from an iwpc child and is ignored.

The proof sits below the core and adds no state to the model: a session
transport whose proof fails or does not come within `PROOF_TIMEOUT` is,
for `step`, a transport that closed (`TransportClosed`), at most 10 s
after it was offered. It does not replace `$/ready` (R20). The proof is
the window adapter's, so the broadcast and custom transports have none,
and before R20 a parent was `connected` at accept: for a child that gave
up (#82, finding 2) the proof's timeout turned "connected forever" into
`reconnecting` after 10 s, with `open()` already resolved. Since the
proof and `$/ready` travel in that order on the same port, a parent now
becomes connected only after both, and a transport it offered but whose
proof failed is closed while it is still `connecting` or `reconnecting`,
which `step` ignores (its handshake timer, or a newer `$/connect`, ends
the wait).

**Broadcast handshake (`noopener`).** The parent generates a connection id and
adds it to the child URL as the `__iwpc` query parameter. The child's tab
keeps it in `sessionStorage` (`iwpc:noopener:connection`), so a later page of
that tab whose URL has no parameter (a navigation over a page without iwpc
and back) still reaches its parent, as a window child does through its
opener. Both sides open the handshake channel `<channelName>:<connectionId>`, which carries only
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
  `$/connect` whose id is the one it accepted last. Each repost of an
  attempt waits twice as long as the one before, from the retry interval
  up to 1 s (#82, finding 9): durations are not in the model, and the
  child's count of posts is the model's `sends`.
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
  `$/bye` closes the parent. The core tells pages apart by epoch; the window
  handshake adds the page's secret (see "Window handshake"), which, unlike
  the epoch, never travels with `targetOrigin` `'*'`.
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

- **R20** The parent is connected only once the child confirms: after
  accepting a `$/connect` it stays `connecting` (or `reconnecting`) on the
  transport it offered, its handshake timer running, until the child's
  `$/ready` arrives on it. A parent that gives up an offered transport (its
  handshake timeout, dispose, `pagehide`, a freeze, a newer `$/connect`)
  sends `$/bye` on it, suspended for a freeze or a newer `$/connect`; a
  connected parent that accepts a newer `$/connect` sends a suspended
  `$/bye` on the session it ends. Without this a child that gave up (its
  handshake timer, `dispose()`) or never got the result left the parent
  `connected` to nobody (#82, findings 2 and 4). A lost `$/ready` (only a
  lossy custom transport loses one) leaves the child connected and the
  parent waiting; the heartbeat on the child notices.

**Reload.** A reloaded child has a new `epoch` and sends `$/connect` again.
The parent keeps the same `Peer` object, rejects every pending outbound call
with `IwpcConnectionLostError`, aborts every in-flight inbound handler, and
switches to the new transport/epoch. `Peer` identity is stable across reloads.

**Parent reload.** A parent page that reloads or navigates away sends a final
`$/bye` on `pagehide` and its children's peers close (reason `bye`, R15).
The protocol adopts nothing (the window tree's `keep` policy reconnects a
child to the next page on purpose, see "Window tree"): the new page has new procedures, state and epoch, and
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
answer. Any other answer (an error, a result other than `null`) is reported
as a protocol error and counts as none: the ping stays unanswered, so no new
one is sent and the timeout runs on (#82, finding 3). `timeout` must therefore exceed `interval` (`RangeError` otherwise); a
slow answer can end a healthy session, which the model allows: the side that
gives up says so with a suspended `$/bye`, and both reconnect (R18). The shell
lets the timeout count only once a ping has gone unanswered for
`timeout - interval`, and lets a timeout that fires late (the page was
throttled, frozen or busy) wait once more so that answers queued behind it
are read first (#36); both are a timer firing late, which the model allows,
and each happens at most once per period, so the timeout counts in the end.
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
  one side closes and the other is not left `connected` (R20); duplicate/late `$/connect` never yields two live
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
  unless its `$/cancel` is lost or the callee's page is gone or frozen.
- **IdSpaces** — no call of a child page has the id of one of its
  `$/connect` attempts.

## Window tree (#73; model checked; core, shell, Web Lock liveness and bindings implemented)

An application's windows form a tree: one root, the windows it opened or
embeds, the windows those opened. This section is the protocol for that
tree. It is checked in `spec/tree/WindowTree.tla`. Its state machine,
`treeStep` in `src/core/tree/`, is explored against the model state for
state (`src/core/tree/model/`). The shell that feeds it is `src/tree/`
(see "Shell" below); what it must guarantee for the model's result to hold
is listed in `src/core/tree/README.md`, one test per obligation.

**Where the tree lives.** In the windows themselves, edge by edge: each
parent-child edge is one iwpc session, and the tree's messages are reserved
messages on it. This works cross-origin and has no single point of failure.
A same-origin `SharedWorker` hub (layer 3 of #73) is planned and not
implemented: it would add a directory and calls between windows that are
not parent and child, and would never decide whether a window closes.
Nothing in the library uses a `SharedWorker` today.

**Why a companion module.** `WindowTree.tla` models each edge's session by
what `Iwpc.tla` proves about it, not by its handshake: (E1) messages on a
session arrive in order and nothing is read from a page after its end was
noticed; (E2) each side eventually notices that the other side's page
ended (Web Lock, closed-window watch, heartbeat, handshake timeout) but
cannot tell a reload from an end for good by that alone; (E3) a call
settles when it is answered or its session's end is noticed; (E4) a
session between two live pages may also drop (a hang past the heartbeat
timeout): nothing sent on it is delivered after the drop, and the session
then comes back to the same pages or each side gives up on it. One edge in
`Iwpc.tla` is 10^5 to 5·10^5 states; a three-edge tree in the same
module would be their product. The companion configs are 6,000 to 166,000
states each and check in two minutes or less; larger bounds are in
`spec/tree/deep/`.

**Browser facts it rests on** (`browser/platform.spec.ts`, Chromium,
Firefox, WebKit): a window opened by script, `noopener` included, can
close itself; `ref.close()` from `pagehide` closes a child on close,
reload and navigation; a `BroadcastChannel` post from `pagehide` is lost
in WebKit about 1 time in 6 to 12 on close or navigation; a Web Lock held
for a page's life is granted to a waiter within about 20 ms of close,
reload, navigation and (Chromium) crash; WebKit severs a window reference
when either side navigates to another site (it reads `closed: true`), and
Chromium and WebKit give the page reached that way no `opener`; a popup
opened on another site from the start keeps both (#82 finding 11).

### Terms

- **Bound child.** A child whose lifetime is bound to its parent's. Its
  **closing set** is itself and its bound descendants, through bound edges
  only; an unbound child starts a new closing set.
- **Goodbye.** What a page tells its children as it ends: `gone` or
  `reload`. Best effort (WebKit loses it).
- **Close request.** `closeWindow()` on a parent's peer for a child: phase 1
  asks the child's closing set, phase 2 closes it. Forced: no phase 1.
- **Release.** `peer.close()` on either side of an edge: the edge ends and
  the child becomes a root. Its window stays open.
- **Drop.** The session of an edge ends while both pages live (one hung
  past the heartbeat timeout, a transport that failed). Not a page end.

### Rules

- **T1. Noticing is the guarantee, the goodbye is a hint.** A child acts on
  noticing that its parent's page ended (E2), whether or not a goodbye came.
  A bound child whose parent is gone closes itself; an unbound one becomes
  a root. `ref.close()` and the goodbye only make it sooner. _Model:_
  `MutantTrustGoodbye` (a bound child closes only when told) leaves a bound
  child open after its parent ended (CascadeCloses).
- **T2. Reload policy.** `close` (default): a parent's reload ends its bound
  children like any other end of its page. `keep`: a child that was not
  told `gone` waits for the same tab to come back and is re-adopted by the
  new page; if nobody comes in time it is orphaned, and a bound orphan
  closes. _Model:_ `MutantNoOrphanTimer` waits for ever for a tab that
  closed during its reload (OrphanResolves). A child's own reload
  is the existing reconnect of `Iwpc.tla`, under both policies.
- **T3. Phase 1, hop by hop.** The parent asks the target; each window
  asks its bound children that are connected, and answers yes only when its
  own `onCloseRequest` and every child it asked said yes. A child that is
  gone or between pages counts as yes. Any no goes straight up and aborts
  the request. _Model:_ `MutantGoneBlocks` (wait for an answer from a child
  that is gone) never ends the request (RequestCompletes).
- **T4. A window being asked opens nothing.** From the ask until its release
  or close, `open()` / `attach()` on that window reject (`IwpcClosingError`).
  _Model:_ `MutantOpenWhileHeld` lets the commit close a child that was
  never asked (NoUnaskedClose).
- **T5. A child that connects to a window in a request joins it.** A child
  that (re)connects to a window that is being asked is asked too, before
  that window answers. One that reconnects to a window closing for a request
  it had consented to is told to close again. _Model:_ without this, the
  window waits for ever for an answer from a re-adopted child it never asked
  (RequestCompletes in `TreeKeepChildReload`).
- **T6. Consent belongs to the window, not the page.** A page that ends while
  it is being asked (closed, reloaded, navigated away) counts as consent;
  a window whose page consented and then reloaded is closed with the rest.
  Windows that were between pages when their parent was asked cannot be
  asked; if the request commits they close with their parent by the binding.
- **T7. A refusal holds while its page lives.** A refusal whose page ends
  before the parent reads it is void, and the parent counts that child as
  gone (T3). _Model:_ without this rule TLC finds a refuser that closed
  before its no was read, and the request then closes its parent
  (RefusalClosesNothing). With it: a request refused by a page that still
  lives closes nothing. `MutantPartialClose` (close those who said yes
  after a refusal) is caught by the same property.
- **T8. Release.** An aborted request is released top-down. A window also
  releases (and tells its children) every request whose asking page ended,
  when it notices that end. A released window keeps nothing of the request
  (the children it asked, their answers). _Model:_ `MutantKeepHeld` leaves a window held
  for ever after the asking page reloaded (HeldReleased).
- **T9. Phase 2, leaves first.** A window told to close tells the children
  that said yes (forced: all bound children), waits until each has closed
  or disconnected, then reports `closed` to its parent and closes. _Model:_
  `MutantTopDown` closes a window before its children (LeavesFirst). Leaves first means every report reaches a live parent, and a
  child never depends on noticing (slow) instead of being told.
- **T10. Only the closing set.** A request closes, directly, only windows in
  its target's closing set; an unbound child of a closing window becomes a
  root and keeps working. Requests travel only along edges, so no window
  closes on a request from outside its ancestors. _Model:_
  `MutantCloseUnbound` (ClosingSetOnly).
- **T11. A request that is not forced ends with its target's page; a
  forced close follows the window.** A request ends when the target reports
  `closed`, and every request on that target ends at once. A request that
  is not forced also ends when the target's page end is noticed or its new
  page is re-adopted: a reloaded target is not closed by it (result
  `reloaded`; the app may ask again). A forced close is about the window:
  while the page that forced it lives, the target is closed whatever page
  it shows: the parent's `ref.close()` where it has a reference, otherwise
  the new page is told to close when it reconnects or is re-adopted. If the
  target's page ended and nothing came back, the parent stops waiting and
  reports it closed; a later reconnect from that window is told to close.
  Every request dies with the page that asked. _Model:_ TLC found two races
  on the first run (a forced close racing the target's reload, a second
  request on a window that a first one closed), each leaving a request open
  for ever (RequestCompletes). `MutantForcedEndsWithPage` (a forced close
  ends with the target's page) leaves the reloaded target open
  (ForcedCloseCloses).
- **T12. Calls.** In-flight calls are not cancelled by phase 1. A call to a
  window that closes is rejected when the caller learns of it: the
  `closed` report or noticing the end (E3). A call by a page that ends dies
  with it. _Model:_ `MutantDropCalls` (forget a child that reported
  `closed` without rejecting the call to it) leaves the call pending for
  ever (CallsSettle).
- **T13. Release.** `peer.close()` on a child's peer, on a parent's peer
  (`iwpc.parent()`), or `iwpc.dispose()` with the page alive (it releases
  every edge) ends the edge and closes no window, and asks no one's
  consent. The releasing side sends `unlink` before `$/bye`; a `$/bye` or a
  transport end without `unlink` is a page end (T1), as before. The child
  becomes a root with its subtree: nothing its former parent does closes it
  from then on. On the parent's side its requests on the child end
  (`released`; a forced one is over too, since the window is no longer in
  its tree); where a window waits for the child's answer, the release counts
  as a refusal (its no may be in flight). On the child's side its own
  `closeWindow()` asks of the parent end `released`, and a refusal it sent
  is withdrawn. `children`, `onChildrenChange`, `tree()` and `path` show the
  release on both sides; the peer's `windowId` and `lifetime` read
  `undefined` from then on. A `pagehide` is never a release: a page that
  ends says `ending` (T1). A parent may release a child that is between
  pages (its page ended, its next one not linked yet) or whose session is
  down (T14): it remembers the release while the child can still come back
  to it (its next page is awaited, or its session may come back to the
  same page), tells the child's next page `unlink` instead of taking it
  back, and sends `unlink` on a session that comes back. Once the child
  cannot come back to it, the release is forgotten: a page of the child
  that comes later is a new root. The shell keeps it for twice the
  child's adopt timeout and 5 s (at most 10 minutes). `peer.close()`
  makes the peer `closed` at once (its listeners run, its calls reject);
  an internal peer of no caller's takes the edge over, carries `unlink` on
  the child's next session, then closes. Attaching or adopting the same
  window again meanwhile ends that internal peer first. If no session
  comes, the child gives up on its own (T14) and a bound one closes.
  `iwpc.dispose()` ends the instance at once: it cannot wait, so a child
  that is between pages or unreachable at that moment is not told; it
  gives up after its adopt timeout like a child whose parent ended. A
  release asked for while the tree is taking a step (from a listener)
  runs after that step and before the peer closes. _Model:_
  `ParentRelease`, `ChildRelease`, `ReadoptReleased`, `ForgetRelease`
  (the step event `childForgotten`);
  `MutantReleaseIgnored` (the child reads `unlink` and stays bound) lets a
  released child be closed by its former parent (ReleaseRespected);
  `MutantReleaseCloses` (the next page of a child released between its
  pages is closed instead of told) breaks ReleaseRespected's second half;
  `MutantReleaseForgotten` (a release between the child's pages is
  forgotten) takes the next page back bound, and `MutantReleaseUnsaid` (a
  session that comes back to the same page does not carry `unlink`) leaves
  the child bound (ReleaseReaches).
- **T14. Edges follow the page, not the session.** A drop (E4) is not a
  page end. Each page has a page id, sent in `link` and `hello`; when the
  session comes back to the same page, the edge resumes: the parent sends
  `sync` (the requests it still has on the child) and re-sends what the
  child has not answered; the child re-sends its answers and drops what the
  parent no longer has. Nothing queued is replayed: every message is
  re-derived from state, so a duplicate is harmless (a repeated `ask` or
  `close` is ignored, `closeMe` carries an id). A `link` from another page
  of the parent's tab is a page end of the old one (T1 then T2). If the
  session stays down for the adopt timeout, each side gives up on its own:
  the parent drops the child (its requests on it end `unreachable`; a
  forced one keeps waiting for the window as in T11), a bound child closes
  as if its parent ended, an unbound one becomes a root. A close request
  issued meanwhile waits for the session, and its timeout runs from when it
  was issued. _Model:_ `Drop`, `Reconnect`, `ParentGiveUp`, `ChildGiveUp`;
  `MutantDropIsEnd` (a drop read as a page end) closes a bound child whose
  parent page lives and is reachable (NoCloseWhileReachable);
  `MutantNoGiveUp` leaves an edge down for ever (EdgeConverges).

### Shell (`src/tree/`)

One `TreeShell` per `createIwpc` holds the window's `TreeState`, its edge
to its parent and one edge per child peer (`open()` or `attach()`; a
`connect()` peer is not part of the tree). It turns sessions and `$/tree`
messages into `treeStep` events and runs the effects.

- **Ids.** A window's id is a random id; which id a page shows, and what
  it takes over from the window's previous page, is decided as in "Window
  identity" below. A request id is the asking window's id, a counter and a
  random part (`<windowId>:<n>.<random>`): a child cannot guess the id of
  a request it was not asked about. A `hello` with another child's id, with
  the id of a window this page kept and has not adopted yet (only
  `adopt()` takes that one), or with an id that changed during a live
  session, is refused; the next page of a child (after a drop or between
  pages) may say another id (its storage was unusable, or it found itself
  a copy): it is the same window to the edge.
- **Wire.** Besides the model's messages (`ask`, `close`, `release`,
  `yes`, `no`, `closed`), `$/tree` carries: `link` (parent to child at each
  session start: binding, policy, adopt timeout, the parent's path, the
  parent page's lock), `hello` (the child's id and page lock), `lock` (the
  sender's page lock, when it was granted after its `link` or `hello`
  went out, or replaced one taken away), `bye` (`gone` or not, sent before the peers
  close, both ways), `path` (a parent's path changed, e.g. it became a
  root), `query` / `reply` (`tree()`), `closeMe` / `closeMeResult`
  (`iwpc.closeWindow()` asks the parent to close this window), `unlink`
  (T13) and `sync` (T14). `link` and `hello` carry the sender's page id. An
  `ask` or `close` carries the asking window's path, the request's timeout
  and when it was issued; a `no` carries the path of the window that
  refused. Durations on the wire must be positive and are capped at the
  longest `setTimeout` delay; ids are at most 128 characters, paths at most
  256 ids. A malformed `$/tree` message, one that only the other side of
  the edge may send, or one to a peer outside the tree (`connect()`), is
  dropped and reported to `onProtocolError` (`invalidTree`). A `no` for a
  request not outstanding on that edge is dropped without a report: after a
  give-up or a release it is an ordinary late answer.
- **Joining.** `open()` and `attach()` resolve once the child said `hello`;
  `parent()` once the parent's `link` arrived. If that does not come within
  the handshake timeout after the session is up (another library version,
  or a page that never joins), the peer is closed and the call rejects with
  `IwpcHandshakeError`.
- **Dispose.** `dispose()` rejects what the tree still owes the caller
  (`tree()`, `closeWindow()` of a root, close requests not settled by the
  release) with `IwpcDisposedError`, and clears its timers.
- **A session that is down.** While the session to a child or to the
  parent is down (T14), nothing of the tree is sent on that edge, even if
  a session is up again: until the other side's `hello` or `link` says
  which page it reaches, the next page could get what was meant for the
  old one. A session that comes back to the same page re-derives what to
  send (T14); another page starts afresh. A child whose session to the
  parent is down posts the adopt beacon as while it waits: the parent's
  page may have died without a word, and its next page may adopt it.
- **A hung page.** With a heartbeat (off by default; for example
  `interval: 1000, timeout: 3000`), a page that hangs for longer than the
  heartbeat timeout drops its sessions (T14). If it runs again within the
  adopt timeout after that (default 10 s, the `adoptTimeout` of the edge),
  both sides resume: the child is still bound, still in `children`, and a
  request issued during the hang is answered. If not, at about heartbeat
  timeout + adopt timeout (13 s with these numbers) each side gives up: a
  bound child closes, an unbound child becomes a root, and the parent
  drops it from `children`. Without a heartbeat a hang ends no session:
  messages wait for the page, and calls for their own timeout.
- **Bounded asks.** A child's own `closeWindow()` asks of its parent run
  at most 8 at a time per edge; one more is refused at once (`refused`, by
  the parent's path). The timeout a child chooses is capped at 5 minutes.
- **Work after a step.** A release or a close asked for while the tree
  takes a step (from a listener) runs after that step, in the order asked;
  one that throws is reported (`reportError`) and the rest still run.
- **Answers.** `onCloseRequest` and every guard from `addCloseGuard` run
  for an `ask`; any `false`, error, or no answer within
  `closeRequestTimeout` (or the request's own `timeout`) is a refusal.
- **Closing a window.** A window that closes for a request posts `closed`,
  disposes its instance (saying `gone`) and calls `window.close()`. Its
  parent then removes its `iframe` or closes the popup, for windows that
  cannot close themselves. A window not opened by script (the user's tab)
  cannot close itself: it is disposed and stays open. `iwpc.closeWindow()`
  on a window with a parent asks the parent to close it; on a root, the
  window asks its own closing set, standing in for its parent.
- **Noticing.** A child watches its parent's window (`opener` or
  `parent`) as a parent watches its children: a window seen closed ended
  for good (goodbye `gone`), which also ends a `keep` wait early. Firefox
  and WebKit clear `window.opener` when the opener closes; the shell keeps
  the reference it first found.
- **Web Locks (layer 2 of #73).** Each page holds a Web Lock of its own
  (`iwpc:page:<random id>`) for as long as it lives, and sends its name in
  `link` and `hello`; a lock granted after those went out is sent in a
  `lock` message, and a lock taken away (`steal`) is replaced by a new one,
  sent the same way. Lock names: `iwpc:page:<id>` (a page),
  `iwpc:window:<id>` (the page showing a window, see "Window identity"),
  `iwpc:connection:<channel>:<id>` (a `noopener` connection). The other end of the edge waits for it: the browser
  grants it when the page ends (close, reload, navigation, a Chromium
  crash). So a `noopener` child notices its parent's silent death, and a
  parent notices its `noopener` child's, without a heartbeat. The grant can
  overtake the page's last messages (its goodbye, a `closed` report), so
  the session ends 500 ms after it (`LOCK_GRACE`), as a heartbeat timeout
  would (the step event `endNoticed`, the model's `HeartbeatTimeout`); a
  session already over by then is left alone. Locks are shared within one
  origin and storage partition only: a page waits for a lock only if it
  sees it held (`navigator.locks.query()`), since a waiter in another lock
  manager would be granted at once. Where it cannot (another origin, a
  partitioned frame, an insecure context without Web Locks) the other
  signals remain: the goodbye, the closed-window watch, the heartbeat and
  the handshake timeout. A page lets its lock go while it is in the
  back/forward cache (a held lock keeps a page out of it) and takes a new
  one on `pageshow`.
- **Back/forward cache.** To the tree, a page restored from the cache is
  the next page of its tab, as after a reload: its own freeze does not
  count as its parent ending, and on `pageshow` an edge that was up waits
  for the parent's `link` under the adopt timer (`resumedTreeState`); the
  parent re-links it when the session comes back. A parent that goes into
  the cache ends its children's sessions as a reload does: a bound child
  under `close` closes, one under `keep` waits.
- **Re-adoption (`keep`).** The parent's page records its `keep` children
  in `sessionStorage` (id, URL, origin; for `noopener`, the channel and
  connection id). While a child waits, it reconnects with its last
  `parent()` options and, for a window child, posts a beacon
  (`{ 'iwpc:adopt': windowId }`, not JSON-RPC) to its opener every 200 ms.
  The next page lists the kept children (`iwpc.keptWindows`) and calls
  `iwpc.adopt(windowId, { remote })`, which takes the window that posted
  the beacon (with the kept origin) and connects to it as `attach()` would;
  a `noopener` child is found on its channel again. A frame cannot be kept:
  it ends with its parent's page.
- **Prerendering.** A prerendered page (`document.prerendering`) claims
  no window id, writes nothing to storage and posts nothing until it is
  shown (`prerenderingchange`): `open()`, `attach()`, `parent()` and the
  bus wait for activation.
- **Limits.** A child whose next page never calls `parent()` is treated
  as gone at the adopt timeout (a bound one closes). The limits of window
  identity are in its table below. A cross-origin frame that navigates
  (not a reload) starts as a new window. A frame cannot be kept:
  `attach()` of an iframe with `onParentReload: 'keep'` rejects with
  `TypeError`.

### Window identity (`src/tree/identity.ts`)

A page shows a window: the same window across its reloads and same-tab
navigations, a new one in a new tab, popup or frame. The window's id, its
edge to its parent and its kept children are stored in `sessionStorage`
(`iwpc:tree:slot:<place>` names the window a place shows, with the time of
its last hand-over and the last time a page of it was known alive;
`iwpc:tree:window:<id>:parent` and `:kept` hold its state). A page takes a
stored id, with that state, only on positive evidence that it is the
window's next page:

- **Primary, where Web Locks exist:** the window lock
  (`iwpc:window:<id>`) is free. A page asks for it with a grace of 1 s (the
  previous page's release may land after the next page asks). Held by
  another page for that long: this page is a copy of a live window. It
  takes a new id under its own key and never writes the original's state.
  The page holds the lock while it shows the window and lets it go at
  every `pagehide`. Until the lock answers the id is provisional: nothing
  is stored under it and no `hello` goes out.
- **Secondary, which decides alone without Web Locks and can veto the
  primary:** the previous page handed the id over at `pagehide` within the
  window's longest adopt timeout (default 10 s), or the page was reloaded
  (navigation type `reload`, or `document.wasDiscarded`) and a page of
  the window was alive within that time plus 4 s (live pages note it every
  2 s while the window has state). A popup with an opener gets a copy of
  the opener's storage: if the opener shows the same id, the page is a
  copy. An opener that is closed or now on another origin cannot be asked;
  it then vetoes a first document (one history entry) and a reload without
  a hand-over.

The hand-over is taken by the first page that reads it. A frame keys its
slot on its `iframe` element (a `data-iwpc-frame` attribute it sets) when
it can reach it, else on its index path from the top, which another frame
may take: such a frame takes its id back only on a reload with a
hand-over. State that no slot names is removed when a page claims its id;
frame slots not alive for an hour, or beyond the 64 most recent, are
removed when no page holds their window lock.

| Case                                                                                                | With Web Locks                                                                                                                                                                    | Without Web Locks                                                     | Stated limit                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reload                                                                                              | Id kept, parent link kept                                                                                                                                                         | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Crash or discarded tab, then reload                                                                 | Id kept, link kept (no hand-over: reloaded, alive recently; the dead page's lock is free)                                                                                         | Same                                                                  | Alive recently: a stamp written every 2 s while the page lives (`setInterval`). A crashed or discarded window keeps its id only when it is reloaded within its adopt timeout plus 4 s of the last stamp; background timer throttling spaces the stamps further apart and narrows this for a crash reload. A window with no stored state is not noted alive: reloaded long after a crash it starts as a new root (it had nothing to lose). A child whose opener is on another origin (from its first page, or since) cannot tell itself from a copy of its opener: it takes a new id, and its parent takes it as the next page of its child (T14). |
| Same-origin navigation, iwpc on both pages                                                          | Id kept, link kept                                                                                                                                                                | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Same-origin navigation over pages without iwpc                                                      | Kept when an iwpc page comes back within the adopt timeout; otherwise a new id, link dropped (a page that calls `parent()` while its opener is there links again, as a new child) | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `location.replace()` in a popup with one history entry                                              | Id kept, link kept (the opener shows another id)                                                                                                                                  | Same                                                                  | Opener closed, or on another origin (from the popup's first page, or since): a new id. A popup whose opener closed has its link dropped; one whose opener is on another origin stays linked (T14).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Popup with an opener (`window.open`, `target=_blank rel=opener`), iwpc created at once, then reload | A new id on its first page; kept across its reloads; link kept                                                                                                                    | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Popup with an opener, iwpc created only after a reload                                              | A new id; the opener's id and link untouched (its lock is held; the opener shows the stored id)                                                                                   | A new id (the opener shows the stored id)                             | After its opener closed or left for another origin, such a popup's crash-reload takes a new id. Any child whose opener is on another origin takes a new id at a crash reload (see the crash row).                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `noopener` popup                                                                                    | Its own id from its first page (no storage copied), kept across reloads                                                                                                           | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Duplicated tab                                                                                      | A new id, link dropped; the original keeps both (its lock is held)                                                                                                                | A new id, unless the original is between pages with a fresh hand-over | A duplicate made while the original shows a page without iwpc, within the hand-over's lifetime: without Web Locks it shares the id. With Web Locks, whichever loads an iwpc page first takes the id: if the duplicate does, it also takes the kept list (`keptWindows`), and the original's next page gets a new id. The parent keeps the window it reaches by reference (the original, under its new id, T14); the duplicate's stored link drops after the adopt timeout. No cheap signal tells the two apart (both have the same storage and history). The navigation type a duplicate reports was not measured (no driver API).                |
| Tab restored after a browser restart                                                                | A new id, link dropped, when the restart took longer than the adopt timeout                                                                                                       | Same                                                                  | Measured in Chromium (headed, `--restore-last-session`): `back_forward`, history and `sessionStorage` restored. Firefox and WebKit restore no session under Playwright: not measured. A restart within the adopt timeout counts as a reload of every restored window: under `close` a bound child closes once its parent's next page does not link it; under `keep` it is adopted again.                                                                                                                                                                                                                                                          |
| Back/forward, from the back/forward cache                                                           | Id kept, link kept (the page lets its locks go at `pagehide` and claims again at `pageshow`; one that finds its lock held then becomes a new window)                              | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Back/forward, loaded again                                                                          | As a same-origin navigation (hand-over)                                                                                                                                           | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Prerendered page                                                                                    | Nothing claimed, stored or posted until activation; then as a navigation                                                                                                          | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Same-origin iframe: reload                                                                          | Id kept (element key)                                                                                                                                                             | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Same-origin iframe: remounted (a new element), or inserted before another                           | A new id; the others unaffected                                                                                                                                                   | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Same-origin iframe: `cloneNode()` of its element (key copied)                                       | A new id under a new key; the original's slot and state untouched                                                                                                                 | Same                                                                  | A clone loaded while the original is between pages may take the hand-over; the original's next page then starts as a new window.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Cross-origin iframe                                                                                 | Reload: id kept (index key); remounted: a new id                                                                                                                                  | Same                                                                  | After a frame is inserted before it, its next reload takes a new id. A frame at a place another live frame holds keeps its state in memory only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| No usable `sessionStorage`                                                                          | Every page a new id; the parent takes it as the next page of its child (T14)                                                                                                      | Same                                                                  | —                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Each row has a unit test on fake windows (`src/tree/shell.test.ts`, "the
decision table", run with and without Web Locks) and, where a driver can
produce it, a test in Chromium, Firefox and WebKit (`browser/tree.spec.ts`).

### Properties (`spec/tree/`)

Safety: **RefusalClosesNothing**, **NoUnaskedClose** (a request that is
not forced closes, directly or through the binding, only windows that
consented or could not be asked), **ClosingSetOnly**, **LeavesFirst**,
**ReleaseRespected** (a released child is never closed by its former
parent's tree, nor lost while the page that released it lives unless it
gave up on its parent), **NoCloseWhileReachable** (a bound child whose parent page
is alive and reachable is never closed by T1).
Liveness under weak fairness of the protocol's steps (never of the user's,
nor of drops and releases):
**CascadeCloses** (every bound descendant of a window that ended for good
closes, unless it was released), **CallsSettle**, **RequestCompletes**,
**HeldReleased**, **OrphanResolves**, **ForcedCloseCloses** (a forced
close ends with the window closed unless the page that forced it ends
first, or the window was released or given up on), **EdgeConverges** (a
dropped edge comes back, or both sides let it go), **ReleaseReaches**
(a child released between its pages or during a drop learns it while
the page that released it lives and the child can still come back to
it). Each has a mutant
in `spec/tree/mutants/`, caught by `check.sh --mutants` and, on the code,
by `src/core/tree/model/` (`pnpm test`).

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
child.close(); // ends the connection; a tree child is released (T13), its window stays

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

iwpc.dispose(); // $/bye to every peer; releases tree edges (T13). On pagehide: the page ends (T1)

// window tree
const iwpc = createIwpc(window, {
  onCloseRequest: ({ from, signal }) => !hasUnsavedWork(), // false refuses
  closeRequestTimeout: 10_000 // no answer in time is a refusal
});
const editor = await iwpc.open('/editor/', {
  remote: editorApi,
  lifetime: 'bound', // default for open(); attach() defaults to 'detached'
  onParentReload: 'keep', // default 'close'
  adoptTimeout: 10_000
});
editor.windowId; editor.lifetime;
await editor.closeWindow(); // { closed: true } | { closed: false, reason: 'refused', by } | …
await editor.closeWindow({ force: true });
iwpc.windowId; iwpc.path; iwpc.children; iwpc.onChildrenChange(render);
await iwpc.tree(); // { windowId, lifetime, state, children }
await iwpc.closeWindow(); // this window, as its parent would
const off = iwpc.addCloseGuard(() => confirm('Close?'));
// after a reload under 'keep'
for (const kept of iwpc.keptWindows) await iwpc.adopt(kept.windowId, { remote: editorApi });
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
  so. A `noopener` connection id is in the child's URL and its tab's
  `sessionStorage`, so a duplicated tab
  (or the URL opened twice) is a second live page on the same handshake
  channel, and each would heal the other away (R7) for as long as both are
  open. `parent()` holds a Web Lock named after the handshake channel for as
  long as its peer is live, released while the page is in the back/forward
  cache and taken again on `pageshow` (the peer closes if another page took
  it meanwhile). A page that cannot take it gets `IwpcHandshakeError` and
  sends nothing. Without Web Locks (an insecure context) nothing is enforced.
  The `noopener` parent reads the same lock (`navigator.locks.query()`, once a
  second) while it is `reconnecting`: free on every read for its handshake
  timeout, the child page is gone and the parent closes with `windowClosed`
  (#82, finding 8), the model's `TransportClosed` then `Dispose`, as for a
  closed window. A child page kept in the back/forward cache that long
  counts as gone (it gives up the lock while cached). The broadcast
  handshake channels are closed while the page is cached and opened again
  on `pageshow` (#82, finding 10): an open channel keeps a page out of the
  cache, and a message on it evicts the page.
- **A popup child watches its opener** and closes with `windowClosed` when
  it closes (#82, finding 9); a parent page that crashed says no goodbye.
  `parent({ maxAttempts })` bounds the search where the child cannot see its
  parent close (`noopener`, an iframe).
- **`connect()` carries one session** (#82, finding 12). When it ends the
  peer closes (`bye` if the other side said goodbye, `transportClosed`
  otherwise) without reporting `reconnecting`: the session's end and
  `Dispose`, two model actions in one run of the shell's queue. A
  transport that is already closed is refused.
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
- **Bounded work per peer** (#82, finding 14). A peer runs at most
  `maxConcurrentHandlers` handlers at once (default 10 000); the shell
  settles a request beyond it at once with an error (`TooManyRequests`),
  without running its handler: a `HandlerSettles` step like any other, so
  the model is unchanged. `step` keeps its handler and request-memory lists
  as arrays: the cap bounds the one, `$/cancel` memory (1 024 ids) the
  other, so each message costs at most a bounded scan. The child keeps at
  most 64 messages for a session channel it has not opened (the parent
  sends nothing there before `$/ready`, so legitimate traffic never fills
  it).
- **Bus.** The contract may hold notifications only (`TypeError` otherwise,
  and a type error). Channel `iwpc-bus:<name>`. `emit.*` throws
  `IwpcTransportError` synchronously for a payload that cannot be cloned and
  `IwpcDisposedError` after `close()`. The `bus()` calls of one `Iwpc` with
  one name share one channel (#82, finding 20): each is a bus with its own
  contract and listeners, and the channel closes with the last of them (and
  on `dispose()`; suspended and resumed as one). So a window does not
  receive its own emits, whichever component made them. Each bus checks a
  message against its own contract: a bus that has the method validates
  with its own schema (two contracts may disagree; each bus dispatches or
  reports by its own); a method that no bus of the name knows is reported
  once (`unknownNotification`). A bus made with `createBus` (or by another
  `Iwpc` in the same window) has a channel of its own and is another
  window to the others. Guarantees (checked on every interleaving by
  `src/bus.model.test.ts`, which has two buses on one window's channel):
  every listener of an open bus of the name in another window gets a valid
  message at most once; nothing reaches the sender's window; nothing is dispatched or reported after `close()`, also when a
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
validation errors carry plain `issues`; never a remote stack. Nothing the
other window sent reaches the application unvalidated through an error:
`IwpcRemoteError.data` keeps only `{ name }`, and `IwpcProtocolError.detail`
keeps only plain facts about the message (`id`, `method`, `code`, `message`,
`reason`, and issues reduced to `{ message, path }`), never its params or
result.

Aborting a call, or its timeout, sends `$/cancel`, so the remote handler's
`ctx.signal` fires — unlike 0.2, where abort only abandoned the local promise
(R17).

Defaults: call timeout 30 s, handshake timeout 10 s, `$/connect` repost
after 100 ms doubling up to 1 s, `closed` poll every 250 ms, Web Lock read
every 1 s, 500 ms from a page lock's grant to the session's end.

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
  (memoized, so StrictMode and re-renders are harmless), through the
  `parentSource` of the next section.
- `usePeerState(peer)` follows `onStateChange` (`undefined` without a peer).
- `useBus` / `useBusListener` wrap `iwpc.bus()`.

The hooks never close a peer on their own unmount: a connection belongs to the
`Iwpc` of the window.

## Framework bindings

`src/binding/` is the part the bindings share. It imports no framework and is
not an entry point:

- `Source<T>`: `get()` (a snapshot that keeps its identity until a change)
  and `subscribe(onChange)`. A source that owns something acquires it on the
  first subscribe and lets go on the last unsubscribe.
- `parentSource(iwpc, options)`: `{ peer, state, error }` over
  `iwpc.parent()`. When the peer closes for a reason other than `disposed`
  (the parent page went away, R15), it calls `iwpc.parent()` again: the
  snapshot is `{ peer: null, state: 'connecting' }` until there is a new
  peer, or `'closed'` with the error when the attempt fails. A failed attempt
  is not repeated.
- `peerStateSource(peer)`, `createHostIwpc(options)` (the window as an
  option, read when called) and `openBus(iwpc, name, contract)` (`null`
  instead of `IwpcDisposedError`, because a binding opens a bus from an
  effect).

Each binding turns a source into its own reactive value and ties `subscribe`
to its own teardown: `vue/` (refs, `onScopeDispose`), `solid/` (accessors,
Solid 1 and 2), `svelte/` (stores, so the entry needs no Svelte compiler),
`angular/` (signals, `DestroyRef`), and `react/` (`useSyncExternalStore`).
Rules they share:

- No binding creates an `Iwpc` on a server or subscribes to anything there.
- A connection belongs to the `Iwpc`, not to the function that reads it:
  only disposing the instance closes a peer.
- Each bus function holds a bus of its own (its contract, its listeners),
  closed with its owner; on a name change the new bus is open before the
  previous one closes. The buses of one `Iwpc` with one name share one
  channel (see the bus above), so two components of a window that open the
  same bus do not hear each other.
- An entry imports its framework and nothing else (`scripts/check-entries.mjs`
  checks the built files).
- Size is checked on the built files, minified and gzipped in the check (the
  published files are not minified): the core entry with its chunks, and
  what each other entry adds on top of it. Measured 2026-12: core 30.1 kB;
  on top of it, React 1.8 kB, Vue 1.8 kB, Solid 1.8 kB, Svelte 1.7 kB,
  Angular 1.8 kB, testing 0.8 kB. Each limit is the measurement plus about
  10%.

## Public entry points

Seven, one line each in `tsdown.config.ts` and in `exports`:

- `@silurus/iwpc`: `createIwpc`, contracts, `messagePortTransport`,
  `broadcastChannelTransport`, error classes, types.
- `@silurus/iwpc/react`, `@silurus/iwpc/vue`, `@silurus/iwpc/solid`,
  `@silurus/iwpc/svelte`, `@silurus/iwpc/angular`: the bindings. Each
  framework is an optional peer dependency.
- `@silurus/iwpc/testing`: `createMemoryTransportPair` and its types.

Not exported: `core`, the wire parser, the `connect/` adapters, `validate`,
`binding/`.

## Non-goals for v1

- JSON-RPC batches.
- Pluggable wire protocols.
- Streaming / subscriptions with back-pressure.
- First-class transferables in contract values (a custom transport can add it).

## Conventions

- TypeScript strict; no `any`; no non-null assertions in library code.
- Tests are vitest, colocated as `*.test.ts`, and assert observable behaviour.
- The 0.2 code (`iwpc-window`, `topic`, `react-hooks`) is gone; `src/index.ts`
  is the v1 surface. Every code sample in the READMEs is a file in
  `packages/iwpc/examples/`, type-checked and compared with the README by a test.
