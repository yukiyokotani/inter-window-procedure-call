# core

The pure peer state machine: `step(state, event) -> [state, effects]`, one
branch per action of [`spec/Iwpc.tla`](../../spec/Iwpc.tla) (the spec
README's action table maps them). The vocabulary is in `types.ts`, one doc
comment per event and effect. This file records what the types cannot say:
what the code adds to the model, why validation is not an event, what the
shell must guarantee, and how conformance is checked.

## Refinements beyond the model

The model keeps these abstract; the code makes them concrete without adding
a behaviour the model forbids.

- **Ids.** Calls and pings: `"<epoch>:<n>"`, `n` from `nextSeq` (the model's
  `issued`). `$/connect`: `"<epoch>:c<attempt>"`, never a request id
  (R16: `iwpc.connect` routes by id). The epoch comes in the options; `core`
  creates nothing random.
- **Transports** are numbers. The parent allocates them (`nextTransport` =
  the model's `nextLink`) and emits `openTransport` with the `$/connect` id
  (R1 names the broadcast channel after it); the child adopts the one its
  shell offered with the result and sends `$/ready` on it. The parent keeps
  the transport it offered in `conn.offered` while `connecting` or
  `reconnecting` (the model's `link["parent"]` before `RecvReady`, R20).
- **Timers** are named (`TimerId`) and armed exactly while the action they
  fire is enabled: `armedTimers(state)` states it and the explorer checks it
  against the effects after every step. Durations come from the options
  (`handshakeTimeout`, `connectRetryInterval`, `heartbeat`) and the `call`
  event (`timeout`). An attempt's first `$/connect` is a `connectRetry`
  timer armed at 0 ms, as in the model, where the first post is a
  `ConnectRetry` step of its own.
- **`maxAttempts`** (child, default unlimited) is the model's `MaxAttempts`
  bound made an option: a session lost with no attempt left closes the
  child (`attemptsExhausted`), exactly the model's `NewAttempt` else-branch.
  A handshake timeout while `reconnecting` is a new attempt too (R19); only
  the first connection's closes the child (`handshakeTimeout`).
- **Heartbeat.** `heartbeat` fires every `interval` and sends `$/ping` unless
  one is unanswered. `heartbeatTimeout` runs for the whole session and is
  re-armed by each answer that is exactly `null`; any other answer is a
  protocol error and does not count: the ping stays out (#82, finding 3). When it fires the session is lost
  (`HeartbeatTimeout`) and a `$/bye` with `{ suspended: true }` goes out on
  it, so that a peer that is merely slow, or runs no heartbeat, reconnects
  too (R18). It can fire while the peer is fine but slow: the model now
  allows that (see "Model change").
- **`$/ping` requests** are answered `null` at once, outside the handler
  table (no handler, no cancel).
- **Error objects** follow the design's table. Handler outcomes become
  `-32601`, `-32602` (`data.issues`), `-32000` (`data.name`); a cancelled
  handler is answered `-32001` whatever it returned (R6). Responses to calls
  become `CallErrorKind`s via `errorKindForCode`; local reasons map
  `timeout`, `aborted`, `disposed`, `connectionLost` (model `how`: timeout,
  abort, disposed, lost). A response with an error settles a call like any
  response (model `ok`).
- **`sendFailed`**: the request could not be sent (`Transport.send` threw,
  e.g. a non-cloneable payload); the call rejects with `transport`. It has
  the shape of `CallTimeout` (settle, nothing sent), which the model allows
  at any time, so the explorer does not offer it separately.
- **User notifications** go out only while connected (dropped otherwise,
  like a call under R5, but with nothing to reject) and come in as
  `deliverNotification`.
- **Invalid or unexpected input never changes state.** A parse failure is a
  `protocolError`; only an invalid _request_ on the current session is also
  answered `-32600` (the shell sets `Inbound.request`). A reserved method
  sent as a request is answered `-32601`; a failure with `id: null`, a
  `$/cancel` without an id, a second request with a running handler's id (it
  cannot be answered without two responses for one id), a bad `$/connect`
  or result, and anything on the handshake path that is not one, are
  `protocolError`s only. Reserved methods cannot be called (`protocol`
  rejection, nothing sent).
- **Request memory (R12).** The model remembers every request id run in a
  session (`seen`); the code remembers the last `REQUEST_MEMORY` (1024) in
  `Session.seen`, oldest first out. A repeated id is a `protocolError`
  (`duplicateRequestId`) and nothing is sent. `$/ping` is not remembered
  (it runs nothing); a duplicated ping is answered twice and the pinger
  ignores the extra answer as unexpected.
- **Suspend and resume (R13)** are the events `suspend` and `resume`
  (`pagehide` / `pageshow` with `persisted`). A suspended child
  (`ChildState.suspended`) runs no attempt: no timer is armed, a result
  that arrives is ignored, and only `resume` starts a new attempt. The
  model's `frozen` flag is the environment's (a frozen page takes no step);
  the code's flag only says which state the page was frozen in.
- **Pinned parent (R14).** `ParentOptions.pin` and `ParentState.pinned`
  (the first accepted child epoch). The model's pinned value is the page
  number; the code reads `childEpoch` from `$/connect`'s params.
- **Closed reasons** travel in `stateChanged`, not in the state, so closed
  states stay one state as in the model.

`nextHandler` (the handler-ref counter) is the one piece of state with no
model variable. It only names handlers for the shell; worlds that differ in
it alone are otherwise identical, which the explorer checks.

## Schema validation is not a `step` event

Validation is asynchronous and lives in the shell, and `step` does not need
its outcome:

- **Params** are validated inside the handler unit that `startHandler`
  starts (lookup, validation, user code). Invalid params are just a handler
  outcome (`invalidParams`). The model already lets a handler take any time,
  be cancelled, or lose its session at any point, so a validation in flight
  is a handler in flight: `$/cancel` aborts its signal once, a session end
  aborts and forgets it, and its later `handlerSettled` is a no-op. AnswerOnce
  holds because only `handlerSettled` for a handler still in the table sends
  a response, and it removes it.
- **Results** are validated after `settle`. `step` removes the call and
  clears its timer in the same step, so a timeout, abort, dispose or session
  end that happens while the shell validates finds no call: SettleOnce holds
  in `step`, and the shell resolves or rejects (`IwpcInvalidResultError`)
  the promise it already owns, once.
- **Notifications** are validated by the shell after `deliverNotification`;
  invalid ones go to `onProtocolError` there.

## What the shell (`peer.ts`) must guarantee

The proof covers `step` composed with an environment that behaves as below.

1. **One event at a time, effects in order.** Run every effect of a step,
   synchronously and in order, before feeding the next event. Order matters:
   `$/bye` is sent before `closeTransport`; the old transport is closed
   before the new one opens (R8); `stateChanged` comes last.
2. **Tag every event with its transport.** `received` and
   `transportClosed` carry the transport the message or close came from,
   including transports `step` already left (it drops them, R2).
3. **Timers.** `armTimer` replaces a timer of the same `timerKey`;
   `clearTimer` cancels it. A timer that fired is removed before its `timer`
   event is fed, and a cleared timer never fires. Use `timerKey` for the
   table.
4. **Fresh refs.** Each `call` has a new `CallRef`; a reused one is ignored.
   Report `handlerSettled` exactly once per `startHandler`, also after an
   abort or a session end. Settle a call's promise only from `settle`.
5. **Transports.** `openTransport` (parent) creates the session transport;
   the result is sent on the handshake path with it. On the child, a
   transport offered with a `handshakeReceived` that `step` does not open in
   that step is dropped _without closing it_ (closing would close the
   parent's current session, which the model does not do). `closeTransport`
   is idempotent; a message sent on a closed transport is lost (a `send`
   that throws for that reason is ignored). Session transports are FIFO per
   direction; the handshake path is FIFO per sending page.
6. **Unsendable payloads.** If sending a call's request throws for its
   payload, feed `sendFailed`. If sending a handler's response throws for
   its payload (the transport is open), send a failure response with the
   same id instead, so the call still gets its one response (nothing went
   out on the throw).
7. **The handshake path** delivers `$/connect` to the parent and results to
   the child; on `pagehide` the shell feeds `dispose` (the model's reload
   posts `$/bye` exactly when connected), except that `pagehide` with
   `persisted` feeds `suspend` and the matching `pageshow` feeds `resume`
   (the model's `Suspend` / `Resume`; the page is frozen in between, so
   nothing else is fed).
8. **`Inbound.request`** is set when the raw message had a `method`
   (taken from `wire`'s `ParseFailure.request`).

### Where `peer.ts` keeps them

Each obligation is marked `Obligation <n>` in `src/peer.ts` where it is
enforced; `src/peer.test.ts` has one `describe` per obligation.

| #   | enforced in `peer.ts`                                                                                                                                                                                                                                                                                                    | tested                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 1   | `#drain`: a queue and a `#running` flag; all effects of a step run before the next event is taken. Re-entrant feeds (listeners, abort listeners, synchronous `onClose`) wait.                                                                                                                                            | `peer.test.ts` "obligation 1"                                                                                      |
| 2   | `#register`: each transport's `onMessage` / `onClose` closure carries its id, also after `step` left it                                                                                                                                                                                                                  | "obligation 2" (a transport that keeps delivering after close)                                                     |
| 3   | `#armTimer` / `#clearTimer`: one timer per `timerKey`; a firing timer checks it is still the table's entry and removes itself before feeding. The heartbeat timeout may wait longer (`#heartbeatGrace`, #36): a timer firing late, each wait at most once per period so that it always fires in the end (#82, finding 3) | "obligation 3", `heartbeat-throttle.test.ts`, `browser/liveness.soak.spec.ts`                                      |
| 4   | `#call` (fresh ref), `#settle` (entry removed first), `#reportHandler` (`reported` flag; every path of `runHandler` ends in it; an abort reports at once)                                                                                                                                                                | "obligation 4" (sync throw, rejection, abort-only, ignored signal, session end, invalid params)                    |
| 5   | `#drain` forgets an unopened offer after its step; `#openTransport` opens only offers; `closeTransport` is idempotent; `#send` ignores a throw from a closed transport                                                                                                                                                   | "obligation 5"                                                                                                     |
| 6   | `#send` feeds `sendFailed` for a call's request, answers an unsendable result with a failure (#82, finding 15: no clone before the send's own), and reports an unsendable notification (`unsendable`)                                                                                                                    | "obligation 6"                                                                                                     |
| 7   | the `connect/` adapters; `createIwpc` disposes every peer on `pagehide`, or suspends and resumes them (`persisted`)                                                                                                                                                                                                      | "obligation 7", `connect/*.test.ts`, `lifecycle.test.ts`, `browser/handshake.spec.ts`, `browser/lifecycle.spec.ts` |
| 8   | `toInbound`                                                                                                                                                                                                                                                                                                              | "obligation 8", `wire/jsonrpc.test.ts` "ParseFailure.request"                                                      |

The shell adds two inputs that are model actions already: the parent's
`childWindow.closed` watch and a custom transport closing feed
`transportClosed` for the current session, then `dispose` (`gone()`; the close
reports `windowClosed` / `transportClosed`). The same pair is fed when a
popup child's opener closes, and when a `noopener` parent finds its child
page's Web Lock free for its handshake timeout while `reconnecting` (#82,
findings 8 and 9). The window tree feeds `endNoticed` for a session when
the other page's Web Lock is granted (`src/tree/lock.ts`): the model's
`HeartbeatTimeout`, which may fire whenever a peer is connected; for the
model such a peer is in `Heartbeat` whether or not it pings. The explorer
checks that `endNoticed` takes the same step as the heartbeat timeout
wherever that fires. A `connect()` peer (`singleSession`) feeds `dispose`
when `step` reports `reconnecting`, and reports neither that state nor
`attemptsExhausted` (finding 12): the session's end and `Dispose`, two model
actions. The handshake path's `suspend` runs after the `suspend` event and
its `resume` before the `resume` event (finding 10); nothing is fed in
between, so obligation 7 is unchanged. A call whose result an asynchronous
schema is still checking is the shell's alone (`step` settled it); its
signal, its deadline, `suspend` and the close end it (#50, finding 13).

## Conformance evidence

- `model/explorer.ts`: the real parent and child `step` composed with an
  environment that offers exactly the model's environment actions (FIFO
  links per session, handshake path, child reload, vanish, parent reload,
  freeze and restore, `$/connect` lost, loss and duplication (requests
  included) up to `MaxFaults`, ports a child has not taken yet (`held`), timers firing whenever armed),
  searched breadth-first. Every state is checked for TypeOK, SettleOnce,
  NoStaleDelivery, ClosedIsQuiet, SessionIsolation, SingleTransport,
  CancelIsSafe, AnswerOnce, RunOnce, SuspendIsQuiet, PinnedToFirstPage and
  IdSpaces,
  computed from the effects (ghost variables),
  plus conformance (armed timers = `armedTimers(state)`, ghost pending calls
  = the state's, one `stateChanged` per status change, no stray
  `protocolError`, a forgotten handler was aborted and its late settle is a
  no-op).
- **Liveness** (`model/graph.ts`). On the finite graph a behaviour ends in a
  strongly connected component; it is weakly fair iff every fairness group
  of the model is taken or disabled somewhere in it (stuttering forever is
  fair iff no group is enabled). EventualSettle (`pending ~> ~pending`)
  fails iff a fair component exists among states where one call is pending;
  HandshakeConverges (`<>[]Q`) fails iff a fair component contains a `~Q`
  state. GiveUpReachesHandler (`P ~> Q`, checked only without faults) fails
  iff a fair component lies among the `~Q` states reachable through `~Q`
  states from a `P` state. All three are exact for the explored graph, not
  approximations.
- **Counts.** `modelKey` maps a world onto the model's variables. For every
  config in `spec/` (the `deep/` ones included, under `IWPC_MODEL=deep`) its image has exactly TLC's distinct-state count and depth;
  the explorer's own worlds exceed it only by the handler-ref counter.
- **Mutants** (`model/mutants.ts`): the spec's mutants as wrappers
  around `step`; each is caught, at minimal bounds by `pnpm test` and at
  `IwpcCalls.cfg`'s bounds by `pnpm --filter @silurus/iwpc test:model`
  (about 50 s; everything above, plus the `$/ping` exchange on the wire at
  small bounds).

## Model change

The explorer fires timers whenever armed. The model allowed
`HeartbeatTimeout` only when the peer was not on the link, although a slow
answer fires it while both sides are connected. The model now allows it
whenever connected and assumes it (weak fairness) only when the peer is
away; every config passes and every mutant is caught.
