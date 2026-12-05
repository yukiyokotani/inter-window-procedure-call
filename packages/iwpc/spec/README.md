# iwpc v1 protocol model

`Iwpc.tla` is the TLA+ specification of the iwpc v1 connection and call
lifecycles. It comes **before** the code: `packages/iwpc/src/core/` (the pure
`step(state, event) -> [state, effects]` function) is written to mirror it, one
`step` branch per action named in the table below. When the model and the code
disagree, the model is right until someone shows otherwise.

```sh
./check.sh             # every config must pass
./check.sh --mutants   # every mutant must be caught
./check.sh --all       # both
./check.sh IwpcCalls.cfg mutants/SettleOnce.cfg   # just these
```

`check.sh` needs Java 11 or newer and looks for it in `$JAVA_HOME`, then on
`PATH` (skipping macOS's stub), then Homebrew's keg-only `openjdk`. It downloads `tla2tools.jar` v1.7.4 once
into `.cache/` (gitignored), checks its SHA-256, and keeps each run's full TLC
output in `.cache/out/`. Read results with pstack's `/statechart`.

**Status:** checked with TLC 1.7.4 on OpenJDK 27: every config passes and
every mutant is caught (`check.sh --all` takes about 80 seconds on an M-series
Mac with all cores). TLC's distinct-state counts match, state for state, an
independent Python mirror written before Java was available.

**Code:** `packages/iwpc/src/core/` exists and is checked against this model
on the real `step` (`src/core/README.md`). Its explorer composes a parent
and a child `step` with an environment offering exactly this model's
environment actions, checks every invariant in every state and both
liveness properties (weak-fairness SCC check), and maps each explored state
onto this model's variables: for all seven configs the image has exactly
TLC's distinct-state count and depth. The nine mutants, rebuilt as wrappers
around `step`, are all caught. `pnpm --filter @silurus/iwpc test:model`
runs it all (about 50 s); `pnpm test` runs a subset in a few seconds. The
explorer found one gap in the model (a spurious heartbeat timeout, now
allowed; see `HeartbeatTimeout`).

## What is modelled

One **parent** peer (its page never reloads) and the **child** page it opened
or embeds. The child page reloads up to `MaxEpoch - 1` times (each load has a
new epoch and a fresh peer) and can vanish for good at any moment.

- **Handshake.** The child posts `$/connect` with id `<epoch>:<attempt>`,
  retrying the same id until a result arrives or its handshake timer fires.
  The parent accepts any id other than the one it accepted last, ends the
  current session, creates a new session transport (a _link_) and replies.
  The child takes a result only for its current attempt.
- **Sessions.** Each accepted `$/connect` creates one link: a `MessageChannel`,
  or a per-connect `BroadcastChannel` (rule R1). Messages on a link are FIFO in
  each direction. A peer acts on session messages only from its current link
  and only while `connected` (R2).
- **Calls.** Both sides call. A call issues id `<epoch>:<n>`, sends the
  request and is pending until a response, its timeout, its abort (which sends
  `$/cancel`), dispose, or the end of the session settles it.
- **Handlers.** A request starts a handler. `$/cancel` aborts its signal once.
  A handler that settles sends exactly one response (R6). A session end aborts
  and forgets every handler.
- **Session end.** `$/bye`, dispose, the transport reporting it closed, a
  heartbeat timeout, a new accepted `$/connect`, or (child) a result showing
  the parent has moved on (R7).
- **Faults** (`MaxFaults`): one session message lost, or one response or
  `$/cancel` delivered twice. A `$/connect` can be lost while the parent is
  not yet listening.

Payloads and schema validation are abstract: a response is just a response,
ok and error settle a call alike. Timers are implicit: a timer is armed exactly
while the action it fires is enabled.

### Transports and old-epoch messages

| path                                                                                   | per epoch?                        | old-epoch messages after a reload                                                                                                                          |
| -------------------------------------------------------------------------------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MessagePort` session                                                                  | yes, one per accepted `$/connect` | parent-bound ones already queued may still arrive on the old port; `step` drops them (R2). Child-bound ones die with the old page.                         |
| `BroadcastChannel` session, as drafted (`<name>:<connectionId>`, shared by every load) | **no**                            | reach the new page and the parent's new session. Unsafe; see R1.                                                                                           |
| `BroadcastChannel` session, per connect (R1)                                           | yes                               | as `MessagePort`.                                                                                                                                          |
| handshake (`window.postMessage`, or the base `BroadcastChannel`)                       | no                                | FIFO per sending page, unordered across pages: page 1's `$/connect` can arrive after page 2's. A result reaches whichever page is alive when it is posted. |

## Assumptions

- Messages in flight are eventually delivered (weak fairness) unless a fault
  drops them; timers eventually fire.
- Nothing is assumed of the user, the page or handlers: a handler may never
  settle, the user may never abort or dispose.
- A dead link is noticed only with the heartbeat on (`Heartbeat = TRUE`).
  Browsers do not reliably report a `MessagePort` closing, and nobody is told
  when a `BroadcastChannel` peer goes away.
- The heartbeat timeout may fire at any time while connected: spuriously,
  when an answer is merely slow, and for certain when the other side is not
  on the link. Fairness assumes only the second.
- The parent page does not reload (a reloaded parent is a new, unrelated
  peer).

## Bounds

| config                   | MaxEpoch | MaxAttempts | MaxSends | ParentCalls | ChildCalls | MaxFaults | Heartbeat | distinct states | depth | TLC time |
| ------------------------ | -------- | ----------- | -------- | ----------- | ---------- | --------- | --------- | --------------- | ----- | -------- |
| `Iwpc.cfg`               | 2        | 2           | 2        | 1           | 0          | 0         | off       | 134,844         | 29    | 7 s      |
| `IwpcChildCalls.cfg`     | 2        | 2           | 2        | 0           | 1          | 0         | off       | 271,533         | 33    | 14 s     |
| `IwpcCalls.cfg`          | 2        | 1           | 1        | 1           | 1          | 0         | off       | 327,526         | 28    | 17 s     |
| `IwpcHeartbeat.cfg`      | 2        | 2           | 1        | 1           | 0          | 0         | on        | 39,195          | 25    | 3 s      |
| `IwpcHeartbeatChild.cfg` | 2        | 2           | 1        | 0           | 1          | 0         | on        | 143,597         | 29    | 8 s      |
| `IwpcFaults.cfg`         | 2        | 2           | 2        | 1           | 0          | 1         | off       | 300,452         | 30    | 16 s     |
| `IwpcFaultsChild.cfg`    | 2        | 2           | 1        | 0           | 1          | 1         | off       | 31,095          | 27    | 1 s      |

`ParentCalls` counts the parent's calls over the whole run, `ChildCalls` the
calls of each child page. Calls in both directions with the full handshake
bounds exceed five million states, so the configs split by concern. A child
that runs out of `MaxAttempts` closes; that is a bound, not a protocol rule.
Mutants use `IwpcCalls.cfg`'s bounds.

## Properties

Each property is one sentence, the harm if it broke, and the mutant that shows
the check can fail (`mutants/<Property>.cfg`).

| property                                      | says                                                                                                                   | harm if broken                                                                                                                                     | mutant                                                                                                    |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| **SettleOnce**                                | Every call settles at most once.                                                                                       | A promise is resolved after it was rejected (or twice): callers see a timeout and then act on a late result.                                       | `MutantNoPendingGuard`: a response settles a call that already timed out.                                 |
| **NoStaleDelivery**                           | A call that settles with a response settles with the answer to its own request.                                        | A caller gets another call's result: data from the previous page load presented as this one's.                                                     | `MutantSharedChannel` + `MutantNoEpochInIds`: page 1's answer settles page 2's call with the same id.     |
| **EventualSettle**                            | Every pending call eventually settles.                                                                                 | `await peer.call.x()` hangs forever when the other window vanishes silently.                                                                       | `MutantNoTimeout`: no timer; the child page vanishes.                                                     |
| **ClosedIsQuiet**                             | A closed peer has no pending call, no running handler, no transport, no armed timer, and sends nothing.                | Disposed peers leak timers and promises and keep talking to a window that has moved on.                                                            | `MutantDisposeKeepsWork`: dispose leaves a call pending.                                                  |
| **SessionIsolation** (added)                  | Every running handler and every pending call belongs to the peer's current session.                                    | A request meant for the old page runs on the new page (or vice versa), after the user was told the session changed, and no later abort reaches it. | `MutantSharedChannel`: the reloaded child runs the parent's request that was sent to the old page.        |
| **SingleTransport** (from HandshakeConverges) | The parent never holds two open transports for its child.                                                              | Two live sessions for one peer: messages split between them, duplicates, leaks.                                                                    | `MutantKeepOldLink`: a late `$/connect` opens a second port.                                              |
| **HandshakeConverges**                        | Eventually both sides are connected on the same transport for good, or one side has closed, or the child page is gone. | Both sides say `connected` but nothing gets through, forever.                                                                                      | `MutantNoHeal`: the parent accepts page 1's late `$/connect` after page 2 connected; page 2 never learns. |
| **CancelIsSafe**                              | A handler's signal is aborted at most once, and an aborted call is never settled again.                                | Abort listeners run twice (double cleanup, double rollback); a cancelled call later resolves.                                                      | `MutantAbortTwice`: `$/cancel`, then dispose aborts the same handler again.                               |
| **AnswerOnce** (added)                        | The callee sends at most one response per request.                                                                     | Two responses for one id: a JSON-RPC violation that a non-iwpc peer may act on twice.                                                              | `MutantCancelReplies`: `-32001` sent on `$/cancel`, then the handler's result too.                        |

`TypeOK` is also checked. EventualSettle and HandshakeConverges are temporal
properties under the fairness above; the rest are invariants.

## Protocol rules this model adds to the draft design

`docs/DESIGN.md` must adopt these; the model encodes them.

- **R1. A new session transport per accepted `$/connect`.** With
  `BroadcastChannel`, `<channelName>:<connectionId>` carries only `$/connect`
  and its result; the session runs on `<channelName>:<connectionId>:<$/connect id>`.
  _Why:_ the drafted shared channel delivers old-epoch traffic into the new
  session (mutant `MutantSharedChannel`): the parent sends a request; the child
  reloads; the new page connects; the new page receives and runs the request
  meant for the old one. With ids lacking the epoch, the old page's answer also
  settles the new page's call. An old page's `$/bye` arriving after the new
  page connected would also drop the new session.
- **R2. `step` acts on a session message only from the current transport and
  only while `connected`; everything else is dropped.** Events carry their
  transport. _Why:_ a closed `MessagePort` can still deliver what was queued.
- **R3. The child retries `$/connect` with the same id until a result arrives
  or its handshake timer fires. The parent ignores a `$/connect` whose id is
  the one it accepted last.** _Why:_ an iframe that loads before `attach()`
  loses its only `$/connect`; a retry of an accepted id must not reset a live
  session or open a second transport.
- **R4. The parent has a handshake timeout too** (`connecting → closed`,
  `open()`/`attach()` reject with `IwpcHandshakeError`). _Why:_ if the child
  page never loads iwpc, `open()` otherwise never settles.
- **R5. A call made while not `connected` rejects at once** with
  `IwpcConnectionLostError` (`IwpcDisposedError` when closed); nothing is
  queued.
- **R6. A callee sends exactly one response per request**, when the handler
  settles, `-32001` if it was cancelled. `$/cancel` itself sends nothing. A
  handler aborted because its session ended sends nothing. _Why:_ answering
  `$/cancel` with `-32001` and then sending the handler's result is two
  responses for one id (mutant `MutantCancelReplies`).
- **R7. Healing.** The child keeps listening on the handshake path while
  connected. A `$/connect` result that is not for its current attempt means
  the parent accepted another `$/connect` and left this child's transport: the
  child ends its session (calls rejected with `IwpcConnectionLostError`,
  handlers aborted) and starts a new attempt with a new id. _Why:_ page 1 posts
  `$/connect` and reloads before the parent reads it; page 2 connects; the
  parent then reads page 1's late `$/connect`, accepts it and closes page 2's
  port; without a heartbeat page 2 never learns, and both sides stay
  `connected` with nothing getting through (mutant `MutantNoHeal`). Ordering
  epochs instead (a counter in `sessionStorage`) was rejected: sandboxed
  iframes may have no storage.
- **R8. Every accepted `$/connect` ends the previous session**, not only a
  reload's: pending outbound calls reject with `IwpcConnectionLostError`,
  in-flight handlers are aborted, the previous transport is closed before the
  new one opens.
- **R9. `$/bye` from the child puts the parent in `reconnecting`** (the child
  may be reloading); `$/bye` from the parent closes the child. `$/bye` and
  transport loss reject pending calls with `IwpcConnectionLostError`.
- **R10. Reconnect is child-initiated.** A child that loses its transport
  (close event or heartbeat) goes to `reconnecting` and starts a new
  `$/connect` attempt; a parent in `reconnecting` waits for one.
- **R11. A handler's signal aborts at most once.** Session end aborts only
  handlers whose signal has not fired; `$/cancel` for an unknown, finished or
  already-aborted id is a no-op. (The design states the goal; the model shows
  the interleaving: `$/cancel`, then dispose.)

## Action ↔ step event mapping

`r` is the role running `step`; event names are `PeerEvent`'s `type` (and
the timer's `kind`) in `src/core/types.ts`, and each branch in
`src/core/step.ts` names its action. Environment rows are not `step` events: they
are what the browser or the user's page does, and the shell (`peer.ts`)
reports their consequences as the events above them.

| TLA+ action                                   | `step` event                                                   | branch / effects                                                              |
| --------------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `Call(r)`                                     | `call` (connected)                                             | new pending call, send request, arm timer                                     |
| `CallWhileDisconnected(r)`                    | `call` (not connected)                                         | reject at once (R5)                                                           |
| `CallTimeout(r, k)`                           | `timer` `call` (also `sendFailed`, same shape)                 | reject `IwpcTimeoutError`                                                     |
| `CallAbort(r, k)`                             | `abort`                                                        | reject `IwpcAbortError`, send `$/cancel`                                      |
| `RecvResponse(r, g)`                          | `received` response                                            | settle the pending call with that id, else ignore                             |
| `RecvRequest(r, g)`                           | `received` request                                             | start handler                                                                 |
| `RecvCancel(r, g)`                            | `received` `$/cancel`                                          | abort that handler's signal once, else no-op                                  |
| `HandlerSettles(r)`                           | `handlerSettled`                                               | send the one response (R6)                                                    |
| `RecvBye(r, g)`                               | `received` `$/bye`                                             | end session; parent `reconnecting`, child `closed` (R9)                       |
| `RecvStale(r, g)`                             | `received` from a non-current transport or while not connected | drop (R2)                                                                     |
| `Dispose(r)`                                  | `dispose`                                                      | send `$/bye`, reject all `IwpcDisposedError`, abort handlers, close           |
| `TransportClosed(r)`                          | `transportClosed`                                              | end session; parent `reconnecting`, child new attempt (R10)                   |
| `HeartbeatTimeout(r)`                         | `timer` `heartbeatTimeout` (also spurious: slow answer)        | as `transportClosed`                                                          |
| `ConnectRetry`                                | `timer` `connectRetry` (child)                                 | post `$/connect` for the current attempt (R3)                                 |
| `ChildHandshakeTimeout`                       | `timer` `handshake` (child)                                    | `closed`, `IwpcHandshakeError`                                                |
| `ParentHandshakeTimeout`                      | `timer` `handshake` (parent)                                   | `closed`, `IwpcHandshakeError` (R4)                                           |
| `RecvConnect(e)`                              | `handshakeReceived` `$/connect` (parent), new id               | end session, open new transport, reply (R8)                                   |
| `RecvConnectDuplicate(e)`                     | `handshakeReceived` `$/connect` (parent), last id or closed    | ignore (R3)                                                                   |
| `RecvConnectResult`                           | `handshakeReceived` result (child), current attempt            | `connected` on the transport it carries                                       |
| `RecvConnectResultForeign`                    | `handshakeReceived` result (child), other id, while connected  | end session, new attempt (R7)                                                 |
| `RecvConnectResultIgnored`                    | `handshakeReceived` result (child), otherwise                  | ignore                                                                        |
| `ChildReload`                                 | environment: child page reloads                                | old page posts `$/bye` on `pagehide`; new page starts at `Init` for the child |
| `ChildGone`                                   | environment: child page vanishes silently                      |                                                                               |
| `ConnectLost(e)`                              | environment: parent not listening yet                          |                                                                               |
| `LoseMessage(g, r)`, `DuplicateMessage(g, r)` | environment: faults                                            |                                                                               |

## What this does not cover

- Payload content, schema validation, and the parser (tested, not modelled).
- The parent page reloading, more than one child per parent, `bus()`.
- Origin and `event.source` checks of the window handshake (security, not
  ordering).
- Real time: timeouts fire nondeterministically, so "too early" and "too late"
  are both explored but durations are not.
- Notifications other than `$/cancel` and `$/bye` (fire-and-forget; nothing
  to settle).
- A peer that does not follow the protocol, beyond one duplicated response or
  `$/cancel`. A duplicated _request_ is not modelled; the callee would run it
  twice.
- Bounds: two page loads, two attempts, two posts per attempt, one or two
  calls, one fault. A pass covers these bounds, not every size.
- Without the heartbeat, a child that vanishes silently leaves the parent
  `connected` until its calls time out; the model allows that and
  HandshakeConverges counts it as "the child page is gone".
