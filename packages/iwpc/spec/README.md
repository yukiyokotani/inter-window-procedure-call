# iwpc v1 protocol model

`Iwpc.tla` is the TLA+ specification of the iwpc v1 connection and call
lifecycles. It comes **before** the code: `packages/iwpc/src/core/` (the pure
`step(state, event) -> [state, effects]` function) is written to mirror it, one
`step` branch per action named in the table below. When the model and the code
disagree, the model is right until someone shows otherwise.

```sh
./check.sh             # every config must pass (Iwpc.tla and tree/)
./check.sh --mutants   # every mutant must be caught (mutants/, tree/mutants/)
./check.sh --all       # both
./check.sh --deep      # the larger bounds in deep/ and tree/deep/ (slow; nightly in CI)
./check.sh IwpcCalls.cfg mutants/SettleOnce.cfg   # just these
```

`check.sh` needs Java 11 or newer and looks for it in `$JAVA_HOME`, then on
`PATH` (skipping macOS's stub), then Homebrew's keg-only `openjdk`. It downloads `tla2tools.jar` v1.7.4 once
into `.cache/` (gitignored), checks its SHA-256, and keeps each run's full TLC
output in `.cache/out/`. Read results with pstack's `/statechart`.

**Status:** checked with TLC 1.7.4 on OpenJDK 27: every config passes and
every mutant is caught (`check.sh --all` takes about 4 minutes on a loaded
M-series Mac, well under one when idle). The `deep/` configs pass too
(`check.sh --deep`, nightly in CI). The first seven configs' counts once
matched, state for state, an independent Python mirror written before Java
was available.

**Code:** `packages/iwpc/src/core/` exists and is checked against this model
on the real `step` (`src/core/README.md`). Its explorer composes a parent
and a child `step` with an environment offering exactly this model's
environment actions, checks every invariant in every state and both
liveness properties (weak-fairness SCC check), and maps each explored state
onto this model's variables: for every config the image has exactly TLC's
distinct-state count and depth. Every mutant, rebuilt as a wrapper around
`step`, is caught. `pnpm --filter @silurus/iwpc test:model` runs it all
(a few minutes); `pnpm test` runs a subset in seconds;
`test:model:deep` explores the `deep/` configs. The explorer found one gap
in the model (a spurious heartbeat timeout, now allowed; see
`HeartbeatTimeout`).

## What is modelled

One **parent** peer and the **child** page it opened or embeds. The child
page reloads up to `MaxEpoch - 1` times (each load has a new epoch and a
fresh peer) and can vanish for good at any moment. The parent page reloads up
to `MaxParentEpoch - 1` times; its new page attaches to the same child window
again, the one case in which two parent loads could interfere (R15). Either
page can be frozen into the back/forward cache and restored, `MaxFreezes`
times in all; a frozen page runs nothing and may never come back (R13).

- **Handshake.** The child posts `$/connect` with id `<epoch>:c<attempt>`,
  retrying the same id until a result arrives or its handshake timer fires.
  The parent accepts any id other than the one it accepted last, ends the
  current session (with a suspended `$/bye` on it), creates a new session
  transport (a _link_) and replies. The child takes a result only for its
  current attempt and confirms it with `$/ready` on the link; only then is
  the parent connected (R20).
- **Sessions.** Each accepted `$/connect` creates one link: a `MessageChannel`,
  or a per-connect `BroadcastChannel` (rule R1). Messages on a link are FIFO in
  each direction. A peer acts on session messages only from its current link
  and only while `connected` (R2).
- **Calls.** Both sides call. A call issues id `<epoch>:<n>`, sends the
  request and is pending until a response, its timeout or its abort (both
  send `$/cancel`, R17), dispose, or the end of the session settles it.
- **Handlers.** A request starts a handler, unless its id already ran in this
  session (R12). `$/cancel` aborts its signal once. A handler that settles
  sends exactly one response (R6). A session end aborts and forgets every
  handler.
- **Session end.** `$/bye`, dispose, the transport reporting it closed, a
  heartbeat timeout, a new accepted `$/connect`, (child) a result showing
  the parent has moved on (R7), or the page going into the back/forward cache
  (R13).
- **Pinned parent** (`PinChild`, the sandboxed-iframe mode): serves only the
  child page it accepted first (R14).
- **Faults** (`MaxFaults`): one session message lost, or one request, response
  or `$/cancel` delivered twice, or one `$/connect` result lost on its way to
  the child (`LoseResult`: a dropped `BroadcastChannel` message, a custom
  transport that throws). A `$/connect` can be lost while the parent is
  not yet listening or is frozen.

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

- One live child page per connection. Window mode makes it so (the parent
  talks to one window); in `noopener` mode, where a duplicated tab shares the
  connection id, the shell enforces it with a Web Lock (#39). Two live pages
  on one connection would each take the other's `$/connect` result for "the
  parent moved" (R7) and heal the other away, forever: modelling that needs a
  second child role, and the rule is to forbid it rather than survive it.
- The handshake and the session travel on separate channels (`hs`,
  `hsBack` and the links). `iwpc.connect` carries both on one transport and
  tells them apart by id, so the model checks that no call id of a child
  page is one of its `$/connect` ids (IdSpaces, R16); the explorer checks
  the same of every request the code sends, pings included.
- A message posted on a session transport reaches the child only once the
  child has taken that transport from a `$/connect` result; until then it
  waits (a `MessagePort` queues until started; the child's broadcast session
  channel buffers from its first `$/connect`, `connect/broadcast.ts`). The
  first version of the extended model let the child drop such messages as
  stale before holding the port, which no browser does; TLC's counterexample
  (a frozen parent's `$/bye` dropped, the child then connected on a dead link)
  was that modelling error (`held`).
- Messages posted to a page that unloads are lost with it; so are a parent's
  handshake messages and a child's results to a frozen page (the window now
  shows another document; a broadcast handshake channel is closed while
  suspended).

- Messages in flight are eventually delivered (weak fairness) unless a fault
  drops them; timers eventually fire.
- Nothing is assumed of the user, the page or handlers: a handler may never
  settle, the user may never abort or dispose.
- A dead link is noticed only by a side that runs the heartbeat
  (`Heartbeat`, a set of roles: both, one or none).
  Browsers do not reliably report a `MessagePort` closing, and nobody is told
  when a `BroadcastChannel` peer goes away.
- The heartbeat timeout may fire at any time while connected: spuriously,
  when an answer is merely slow, and for certain when the other side is not
  on the link. Fairness assumes only the second. The side whose timeout
  fires posts a suspended `$/bye` on the session it ends (R18).
- A reloaded parent page is a new peer (new epoch, nothing accepted). It
  reaches the old child only if it attaches to the same window again (a
  named popup re-acquired with `window.open('', name)`); a `noopener` child's
  channel name and a popup reference are gone with the old page, and iframes
  die with it. The model takes the worst case: the new page always attaches.

## Bounds

| config                          | MaxEpoch | MaxParentEpoch | MaxAttempts | MaxSends | ParentCalls | ChildCalls | MaxFaults | MaxFreezes | Heartbeat | PinChild | distinct states | depth | TLC time |
| ------------------------------- | -------- | -------------- | ----------- | -------- | ----------- | ---------- | --------- | ---------- | --------- | -------- | --------------- | ----- | -------- |
| `Iwpc.cfg`                      | 2        | 1              | 2           | 2        | 1           | 0          | 0         | 0          | none      | off      | 281,866         | 31    | 59 s     |
| `IwpcChildCalls.cfg`            | 2        | 1              | 2           | 1        | 0           | 1          | 0         | 0          | none      | off      | 24,392          | 28    | 49 s     |
| `IwpcCalls.cfg`                 | 2        | 1              | 1           | 1        | 1           | 1          | 0         | 0          | none      | off      | 594,946         | 30    | 206 s    |
| `IwpcHeartbeat.cfg`             | 2        | 1              | 2           | 1        | 1           | 0          | 0         | 0          | both      | off      | 439,403         | 32    | 159 s    |
| `IwpcHeartbeatParent.cfg`       | 2        | 1              | 2           | 1        | 1           | 0          | 0         | 0          | parent    | off      | 85,660          | 31    | 16 s     |
| `IwpcHeartbeatChild.cfg`        | 1        | 1              | 2           | 1        | 0           | 1          | 0         | 0          | child     | off      | 4,532           | 19    | 10 s     |
| `IwpcFaults.cfg`                | 2        | 1              | 2           | 1        | 1           | 0          | 1         | 0          | none      | off      | 53,713          | 23    | 58 s     |
| `IwpcFaultsChild.cfg`           | 2        | 1              | 2           | 1        | 0           | 1          | 1         | 0          | none      | off      | 131,818         | 29    | 47 s     |
| `IwpcParentReload.cfg`          | 1        | 2              | 2           | 2        | 1           | 0          | 0         | 0          | none      | off      | 19,812          | 27    | 7 s      |
| `IwpcParentReloadHeartbeat.cfg` | 1        | 2              | 2           | 1        | 1           | 0          | 0         | 0          | both      | off      | 29,362          | 25    | 7 s      |
| `IwpcBfcache.cfg`               | 1        | 1              | 3           | 1        | 1           | 0          | 0         | 2          | none      | off      | 161,327         | 26    | 19 s     |
| `IwpcBfcacheChild.cfg`          | 1        | 1              | 3           | 1        | 0           | 1          | 0         | 2          | none      | off      | 200,805         | 26    | 38 s     |
| `IwpcPinned.cfg`                | 2        | 1              | 2           | 1        | 1           | 0          | 0         | 1          | none      | on       | 43,764          | 23    | 8 s      |
| `IwpcCombined.cfg`              | 1        | 1              | 2           | 1        | 1           | 0          | 1         | 1          | both      | off      | 119,106         | 22    | 90 s     |

Times are from one `check.sh --all` run on an M-series Mac shared with
other jobs; on an idle machine they are shorter. The counts went down when
a child started taking a port only with the handshake result (`held`), which
removes deliveries the browser cannot make, up again with R17 (a timed-out
call puts a `$/cancel` on the link), and again with R19: a reconnecting child
now starts new attempts instead of closing, and R18 puts a `$/bye` on the
link. With a heartbeat on both sides and child calls that is 1.4 million
states (673 s), so `IwpcHeartbeatChild.cfg` runs the heartbeat on the child
only and the both-sides case is `deep/IwpcDeepHeartbeatChild.cfg`.
`Heartbeat` lists the roles that run it.

R20 (the `$/ready` step and the `$/bye` on a withdrawn offer) raised three
configs past ten minutes each: `IwpcChildCalls.cfg` to 875,593 states,
`IwpcFaults.cfg` to 1,411,831 and `IwpcHeartbeatChild.cfg` to 1,221,442.
Their earlier bounds moved unchanged to `deep/IwpcDeepChildCalls.cfg`,
`deep/IwpcDeepFaults.cfg` and `deep/IwpcDeepHeartbeatChildOnly.cfg`, which
run nightly; the fast configs send one `$/connect` per attempt
(`IwpcChildCalls.cfg`, `IwpcFaults.cfg`) or load the child once
(`IwpcHeartbeatChild.cfg`). `IwpcCombined.cfg` is the one config with a
fault, a freeze and a heartbeat on both sides at once.

`ParentCalls` counts the parent's calls over the whole run, `ChildCalls` the
calls of each child page. Calls in both directions with the full handshake
bounds exceed five million states, so the configs split by concern.
`MaxParentEpoch` counts parent pages (2 = one reload), `MaxFreezes` the
times a page goes into the back/forward cache over the run. A child
that runs out of `MaxAttempts` closes; that is a bound, not a protocol rule.
Mutants use `IwpcCalls.cfg`'s bounds unless their config says otherwise.

### Deep configs (`./check.sh --deep`)

Larger bounds in `deep/`, run nightly by CI (`.github/workflows/model-deep.yml`)
and on demand. Every one must pass.

DeepCalls first had two calls on each side: TLC passed 10 million distinct
states with 5 million still queued after an hour, past the nightly job's
budget, so the child makes one call. `pnpm test:model:deep` runs the explorer
on every deep config except DeepCalls and DeepBfcache: the explorer keeps
every world in memory, and DeepBfcache ran out of a 12 GB heap at 2.9
million states (DeepHeartbeatChild's 2.4 million fit; the seven, with the two
tree deep configs, run in about 8 minutes).

| config                                | what it raises                                      | MaxEpoch | MaxParentEpoch | MaxAttempts | MaxSends | ParentCalls | ChildCalls | MaxFaults | MaxFreezes | distinct states | depth | TLC time |
| ------------------------------------- | --------------------------------------------------- | -------- | -------------- | ----------- | -------- | ----------- | ---------- | --------- | ---------- | --------------- | ----- | -------- |
| `deep/IwpcDeepEpochs.cfg`             | three child page loads                              | 3        | 1              | 2           | 1        | 1           | 0          | 0         | 0          | 165,828         | 29    | 123 s    |
| `deep/IwpcDeepCalls.cfg`              | two concurrent parent calls, with a fault           | 1        | 1              | 1           | 1        | 2           | 1          | 1         | 0          | 4,902,441       | 27    | 2308 s   |
| `deep/IwpcDeepParentReload.cfg`       | parent reload with calls both ways                  | 1        | 2              | 2           | 2        | 1           | 1          | 0         | 0          | 1,404,491       | 33    | 860 s    |
| `deep/IwpcDeepParentReloadFaults.cfg` | parent reload with a lost or duplicated message     | 1        | 2              | 2           | 2        | 0           | 0          | 1         | 0          | 2,523           | 18    | 5 s      |
| `deep/IwpcDeepHeartbeatChild.cfg`     | heartbeat on both sides, a child call               | 2        | 1              | 2           | 1        | 0           | 1          | 0         | 0          | 2,391,621       | 37    | 1679 s   |
| `deep/IwpcDeepBfcache.cfg`            | two freezes with calls both ways                    | 1        | 1              | 3           | 1        | 1           | 1          | 0         | 2          | 11,202,094      | 32    | 6191 s   |
| `deep/IwpcDeepChildCalls.cfg`         | two `$/connect` sends per attempt, a child call     | 2        | 1              | 2           | 2        | 0           | 1          | 0         | 0          | 875,593         | 37    | 775 s    |
| `deep/IwpcDeepFaults.cfg`             | two `$/connect` sends per attempt, with a fault     | 2        | 1              | 2           | 2        | 1           | 0          | 1         | 0          | 1,411,831       | 32    | 740 s    |
| `deep/IwpcDeepHeartbeatChildOnly.cfg` | two child page loads, child heartbeat, a child call | 2        | 1              | 2           | 1        | 0           | 1          | 0         | 0          | 1,221,442       | 36    | 604 s    |

## Properties

Each property is one sentence, the harm if it broke, and the mutant that shows
the check can fail (`mutants/<Property>.cfg`).

| property                                      | says                                                                                                                                                                                 | harm if broken                                                                                                                                          | mutant                                                                                                                                                      |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **SettleOnce**                                | Every call settles at most once.                                                                                                                                                     | A promise is resolved after it was rejected (or twice): callers see a timeout and then act on a late result.                                            | `MutantNoPendingGuard`: a response settles a call that already timed out.                                                                                   |
| **NoStaleDelivery**                           | A call that settles with a response settles with the answer to its own request.                                                                                                      | A caller gets another call's result: data from the previous page load presented as this one's.                                                          | `MutantSharedChannel` + `MutantNoEpochInIds`: page 1's answer settles page 2's call with the same id.                                                       |
| **EventualSettle**                            | Every pending call eventually settles.                                                                                                                                               | `await peer.call.x()` hangs forever when the other window vanishes silently.                                                                            | `MutantNoTimeout`: no timer; the child page vanishes.                                                                                                       |
| **ClosedIsQuiet**                             | A closed peer has no pending call, no running handler, no transport, no armed timer, and sends nothing.                                                                              | Disposed peers leak timers and promises and keep talking to a window that has moved on.                                                                 | `MutantDisposeKeepsWork`: dispose leaves a call pending.                                                                                                    |
| **SessionIsolation** (added)                  | Every running handler and every pending call belongs to the peer's current session.                                                                                                  | A request meant for the old page runs on the new page (or vice versa), after the user was told the session changed, and no later abort reaches it.      | `MutantSharedChannel`: the reloaded child runs the parent's request that was sent to the old page.                                                          |
| **SingleTransport** (from HandshakeConverges) | The parent never holds two open transports for its child.                                                                                                                            | Two live sessions for one peer: messages split between them, duplicates, leaks.                                                                         | `MutantKeepOldLink`: a late `$/connect` opens a second port.                                                                                                |
| **HandshakeConverges**                        | Eventually both sides are connected on the same transport for good, or one side has closed and the other is not connected, or the child page is gone.                                | Both sides say `connected` but nothing gets through, forever; or one side says `connected` to a peer that has closed (#82).                             | `MutantNoHeal` (with a lost `$/bye`): the parent accepts page 1's late `$/connect` after page 2 connected; page 2 never learns. `MutantNoReady`: see below. |
| **CancelIsSafe**                              | A handler's signal is aborted at most once, and an aborted call is never settled again.                                                                                              | Abort listeners run twice (double cleanup, double rollback); a cancelled call later resolves.                                                           | `MutantAbortTwice`: `$/cancel`, then dispose aborts the same handler again.                                                                                 |
| **AnswerOnce** (added)                        | The callee sends at most one response per request.                                                                                                                                   | Two responses for one id: a JSON-RPC violation that a non-iwpc peer may act on twice.                                                                   | `MutantCancelReplies`: `-32001` sent on `$/cancel`, then the handler's result too.                                                                          |
| **RunOnce** (added, R12)                      | The callee runs at most one handler per request, also when the request is delivered twice.                                                                                           | A duplicated request runs a side effect twice (a payment, an insert) and is answered twice.                                                             | `MutantNoRequestMemory`: the callee drops a repeated id only while its handler runs.                                                                        |
| **SuspendIsQuiet** (added, R13)               | A page in the back/forward cache holds no session: no pending call, no running handler, no transport.                                                                                | A restored page resumes a session the other side gave up on: calls hang, handlers answer into a dead port, the other side never learns.                 | `MutantFreezeKeepsSession`: `pagehide`/`pageshow` with `persisted` do nothing.                                                                              |
| **PinnedToFirstPage** (added, R14)            | A pinned parent only ever serves the first child page it accepted.                                                                                                                   | A sandboxed frame that navigates itself to another document (a link in a widget) takes over the session, with the parent's data and procedures.         | `MutantNoPin`: a pinned parent accepts `$/connect` from any child page.                                                                                     |
| **GiveUpReachesHandler** (added, R17)         | Once a caller gives up on a call (timeout or abort), the callee's handler for it is eventually aborted, unless the `$/cancel` for it is lost or the callee's page is gone or frozen. | A caller that retries on timeout piles up handlers that never settle on the callee, each holding memory, timers and work, until the session ends (#43). | `MutantTimeoutNoCancel`: a timeout sends no `$/cancel`.                                                                                                     |
| **IdSpaces** (added, R16)                     | No call of a child page carries the id of one of that page's `$/connect` attempts.                                                                                                   | Over `iwpc.connect` (one transport) the child takes a call's response for a `$/connect` result: every second call and ping times out (#38).             | `MutantSharedIdSpace`: `$/connect` ids are `<epoch>:<attempt>`, the shape of call ids.                                                                      |

`TypeOK` is also checked. EventualSettle and HandshakeConverges are temporal
properties under the fairness above; the rest are invariants.
HandshakeConverges also counts "a page stays in the back/forward cache" as
settled, as it already counted "the child page is gone": a page frozen for
good runs nothing, exactly like a vanished one. Without freezes
(`MaxFreezes = 0`) the property is unchanged. `MutantFreezeKeepsSession`
also violates it (`mutants/FrozenSessionConverges.cfg`): the browser closes
the frozen page's port, nobody is told without the heartbeat, and both sides
stay `connected` with nothing getting through.

A closed child counts only if it did not close itself while reconnecting
(the ghost `quit`, R19): a user's `dispose()` and a child that closes on its
own look the same in every other variable. Three more mutants violate the
property: `MutantSilentHeartbeat` (`mutants/HeartbeatConverges.cfg`, R18),
`MutantReconnectGivesUp` (`mutants/ReconnectConverges.cfg`, R19) and
`MutantNoReady` (`mutants/ReadyConverges.cfg`, R20).

A closed side counts only if the other side is not left `connected` (#82,
findings 2 and 4: before, "one side has closed" was enough, and a parent
left `connected` to a child that had given up passed). Two excuses, both
recorded by the ghost `lostOn` (the session messages a fault dropped) and
both only while the heartbeat is not on both sides: a side left
`connected` across from a closed one after a lost session message on that
session (a lost `$/bye`: nobody can tell without the heartbeat), and a
session the parent never confirmed after a lost `$/ready`. A lost
`$/connect` result (`LoseResult`) excuses nothing. `IwpcCombined.cfg` runs
a fault, a freeze and the heartbeat on both sides together (#82, finding
23), where neither excuse applies.

GiveUpReachesHandler used to hold only when `MaxFaults = 0` and to excuse
either page being frozen. Now only a lost `$/cancel` on the handler's own
session excuses it (`lostOn`), and only the callee's page being frozen: a
caller that freezes ends its session with a suspended `$/bye`, which
aborts the handler (#82, finding 23). It is checked in the fault configs
too.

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
- **R12. A callee runs each request id at most once per session.** A
  request whose id was already started in this session (running or answered)
  is dropped and reported (`duplicateRequestId`); nothing is sent. The code
  remembers the last 1024 ids (`REQUEST_MEMORY`), the model all of them; a
  duplicate arriving after 1024 later requests would run again. `$/ping` is
  answered at once and not remembered (a duplicated ping is answered twice;
  the pinger ignores the second answer). _Why:_ TLC, with requests added to
  the duplicable messages and the old rule (drop only while the handler runs):
  the parent calls; the request is delivered twice; the child runs it and
  answers; the child runs the duplicate and answers again (AnswerOnce
  violated in 10 steps; RunOnce added for the side effect).
- **R13. The back/forward cache.** `pagehide` with `persisted` is not a
  dispose but a `suspend`: a connected peer sends `$/bye` with
  `{ suspended: true }` and ends its session as if its transport were lost
  (calls reject with `IwpcConnectionLostError`, handlers are aborted); a
  handshaking child stops its attempt. `pageshow` with `persisted` is a
  `resume`: a suspended child starts a new `$/connect` attempt with a new id;
  a parent waits as it was. A child that receives a suspended `$/bye` starts
  a new attempt (instead of closing, R9); a parent goes `reconnecting` as on
  any `$/bye`. _Why a new id:_ the parent may have accepted the old attempt
  while the child was frozen and now ignores it as a retry (R3). _Why not keep
  the session_ (`MutantFreezeKeepsSession`, the other option in #26): the
  browser may close a frozen page's ports, and nobody is told without the
  heartbeat (HandshakeConverges violated); a frozen page also keeps calls and
  handlers that cannot progress (SuspendIsQuiet violated).
- **R14. A pinned parent serves one child page.** With `PinChild` (the
  `sandboxed` attach option) the parent records the epoch of the first child
  page it accepts and ignores `$/connect` from any other epoch; a final
  `$/bye` from that page closes the parent (`bye`), a suspended one leaves it
  `reconnecting` for the same page to come back.
- **R15. A parent page that goes away ends its children's sessions for
  good.** Its `pagehide` sends a final `$/bye`: the child closes (`bye`, R9).
  A reloaded parent page is a new peer and does not adopt children; a child
  page that wants to connect to it calls `parent()` again once its peer has
  closed (a new peer, which the model covers as a child reload). R7 now heals
  on _any_ result received while connected, also one for the current attempt.
  _Why:_ TLC (`IwpcParentReload.cfg`, HandshakeConverges): the parent accepts
  `$/connect` and reloads before the child reads the result; the new parent
  page accepts the child's retry of the same attempt id; the child connects
  on the old page's dead port and ignored the new page's result as its own;
  both sides stayed `connected` on different links. With the old page's final
  `$/bye` delivered the child closes instead; when it is lost (a fault) the
  new result heals it (`deep/IwpcDeepParentReloadFaults.cfg`).
- **R16. `$/connect` ids and request ids never meet.** A `$/connect` id is
  `<epoch>:c<attempt>`, a request id `<epoch>:<n>`. _Why:_ TLC
  (`IwpcChildCalls.cfg`, IdSpaces, 5 states): the child connects with
  `$/connect` `<<1, 1>>`, then calls; the call's id is `<<1, 1>>` too. The
  model keeps the handshake on its own channel, so nothing went wrong there,
  but `iwpc.connect` carries both on one transport and routes a response by
  its id: the second call (code ids count from 0) and the second ping were
  taken for an invalid `$/connect` result and timed out (#38, found by the
  red team, not by the explorer: the explorer delivered handshake and session
  messages on separate channels, as the model does). The explorer now
  records every id the code sends and checks the same invariant.
- **R17. A timeout cancels like an abort.** A call that times out sends
  `$/cancel`, so the callee's `ctx.signal` aborts. _Why:_ TLC
  (`IwpcCalls.cfg`, GiveUpReachesHandler, 11 states): the child calls, its
  call times out, the parent starts the handler, which never settles; nothing
  ever aborts it, and a caller that retries on timeout grows the callee's
  running handlers without bound (#43). A lost `$/cancel` leaves the
  handler to the end of the session, as before; the property excuses only
  that (`lostOn`).
- **R18. A heartbeat timeout tells the other side.** The side whose
  heartbeat timeout fires posts `$/bye` with `suspended: true` on the session
  it ends; the other side ends it too and the two reconnect. _Why:_ TLC
  (`mutants/HeartbeatConverges.cfg`, HandshakeConverges, 10 states, with
  the heartbeat on the parent only): the parent's timeout fires while the
  child is merely slow; the parent waits in `reconnecting`, the child stays
  `connected` on a link nobody reads, and no fair action ever moves either
  (#35: a hung or throttled child, measured in all three engines). With
  both sides running a heartbeat the child's own timeout used to hide this.
- **R19. A reconnecting child keeps trying.** When its handshake timer fires
  while `reconnecting`, the child starts a new attempt (new id) instead of
  closing; only the first connection fails with `IwpcHandshakeError`.
  _Why:_ TLC (`mutants/ReconnectConverges.cfg`, HandshakeConverges, 10
  states): the child's heartbeat ends the session and it tells the parent
  (R18); before the parent's result arrives its handshake timer fires and it
  closes for good while the parent waits. In the browser a parent tab that is
  unresponsive for `heartbeat.timeout + handshakeTimeout` cost its child the
  peer (#37). `maxAttempts` still bounds the attempts (unbounded by
  default).
- **R20. The parent is connected only once the child confirms.** The
  parent that accepts a `$/connect` offers a link and stays `connecting`
  (or `reconnecting`) on it, its handshake timer running, until the
  child's `$/ready` arrives on that link: the child sends it as its first
  message once it takes the link from the result. A parent that gives up
  an offered link (its handshake timer, dispose, `pagehide`, a freeze, a
  newer `$/connect`) posts `$/bye` on it, suspended for a freeze or a newer
  `$/connect`; so does a connected parent that accepts a newer `$/connect`
  (R8), which makes healing (R7) the backup for a lost `$/bye`. _Why:_ TLC
  (`Iwpc.cfg`, the stronger HandshakeConverges, 9 states): the child posts
  `$/connect` and retries it; the parent accepts the first and ignores the
  retry (R3); the child's handshake timer fires and it closes; its
  `parent()` rejects with `IwpcHandshakeError`; the result arrives and is
  ignored. The parent stayed `connected` for good, to nobody (#82, finding
  2; the same with a lost result, finding 4, or a child disposed while the
  result was in flight). Re-sending the result on a retry was rejected: a
  `MessagePort` can be transferred once, and the parent cannot tell a lost
  result from one still in flight.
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

| TLA+ action                                   | `step` event                                                                                | branch / effects                                                                                                                          |
| --------------------------------------------- | ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `Call(r)`                                     | `call` (connected)                                                                          | new pending call, send request, arm timer                                                                                                 |
| `CallWhileDisconnected(r)`                    | `call` (not connected)                                                                      | reject at once (R5)                                                                                                                       |
| `CallTimeout(r, k)`                           | `timer` `call` (also `sendFailed`, which sends nothing)                                     | reject `IwpcTimeoutError`, send `$/cancel` (R17)                                                                                          |
| `CallAbort(r, k)`                             | `abort`                                                                                     | reject `IwpcAbortError`, send `$/cancel`                                                                                                  |
| `RecvResponse(r, g)`                          | `received` response                                                                         | settle the pending call with that id, else ignore                                                                                         |
| `RecvRequest(r, g)`                           | `received` request, id not yet run in this session                                          | start handler, remember the id (R12)                                                                                                      |
| `RecvRequestRepeated(r, g)`                   | `received` request, id already run in this session                                          | drop, `protocolError` `duplicateRequestId` (R12)                                                                                          |
| `RecvCancel(r, g)`                            | `received` `$/cancel`                                                                       | abort that handler's signal once, else no-op                                                                                              |
| `HandlerSettles(r)`                           | `handlerSettled`                                                                            | send the one response (R6)                                                                                                                |
| `RecvBye(r, g)`                               | `received` `$/bye`                                                                          | end session; parent `reconnecting` (pinned: `closed` on a final one, R14), child `closed` (R9), or a new attempt on a suspended one (R13) |
| `Suspend(r)`                                  | `suspend` (`pagehide` with `persisted`)                                                     | suspended `$/bye` if connected (parent: or on an offered link), end session; child: no attempt (R13, R20)                                 |
| `Resume(r)`                                   | `resume` (`pageshow` with `persisted`)                                                      | child: new attempt with a new id (R13)                                                                                                    |
| `RecvStale(r, g)`                             | `received` from a non-current transport or while not connected                              | drop (R2)                                                                                                                                 |
| `Dispose(r)`                                  | `dispose`                                                                                   | send `$/bye` (parent: also on an offered link), reject all `IwpcDisposedError`, abort handlers, close                                     |
| `TransportClosed(r)`                          | `transportClosed`                                                                           | end session; parent `reconnecting`, child new attempt (R10)                                                                               |
| `HeartbeatTimeout(r)`                         | `timer` `heartbeatTimeout` (also spurious: slow answer); `endNoticed` (a page lock granted) | send `$/bye` `{ suspended: true }` (R18), then as `transportClosed`                                                                       |
| `ConnectRetry`                                | `timer` `connectRetry` (child)                                                              | post `$/connect` for the current attempt (R3)                                                                                             |
| `ChildHandshakeTimeout`                       | `timer` `handshake` (child)                                                                 | `connecting`: `closed`, `IwpcHandshakeError`; `reconnecting`: a new attempt (R19)                                                         |
| `ParentHandshakeTimeout`                      | `timer` `handshake` (parent)                                                                | `$/bye` on an offered link, `closed`, `IwpcHandshakeError` (R4, R20)                                                                      |
| `RecvConnect(e)`                              | `handshakeReceived` `$/connect` (parent), new id                                            | suspended `$/bye` on the link it leaves, end session, open new transport, reply; wait for `$/ready` (R8, R20)                             |
| `RecvReady(g)`                                | `received` `$/ready` (parent) on the offered transport                                      | `connected` (R20)                                                                                                                         |
| `RecvConnectDuplicate(e)`                     | `handshakeReceived` `$/connect` (parent), last id, closed, or not the pinned page           | ignore (R3, R14)                                                                                                                          |
| `RecvConnectResult`                           | `handshakeReceived` result (child), current attempt                                         | `connected` on the transport it carries, send `$/ready` on it (R20)                                                                       |
| `RecvConnectResultForeign`                    | `handshakeReceived` result (child), any id, while connected                                 | end session, new attempt (R7, R15)                                                                                                        |
| `RecvConnectResultIgnored`                    | `handshakeReceived` result (child), otherwise                                               | ignore                                                                                                                                    |
| `ChildReload`                                 | environment: child page reloads                                                             | old page posts `$/bye` on `pagehide`; new page starts at `Init` for the child                                                             |
| `ChildGone`                                   | environment: child page vanishes silently (or is evicted from the back/forward cache)       |                                                                                                                                           |
| `ParentReload`                                | environment: parent page reloads, the new page attaches again                               | old page posts a final `$/bye` on `pagehide`; new parent peer at `Init` (R15)                                                             |
| freeze / restore                              | environment: `Suspend(r)` / `Resume(r)` above, page frozen in between                       | a frozen page takes no step; messages to it wait or are lost                                                                              |
| `ConnectLost(e)`                              | environment: parent not listening yet                                                       |                                                                                                                                           |
| `LoseMessage(g, r)`, `DuplicateMessage(g, r)` | environment: faults                                                                         |                                                                                                                                           |
| `LoseResult`                                  | environment: a `$/connect` result is lost (fault)                                           |                                                                                                                                           |

## The window tree (`tree/WindowTree.tla`)

A companion module for the window tree of #73: bound lifetimes, the cascade
when a window ends for good, the two-phase close request with refusal,
forced close, windows that vanish without a word, a parent's reload
under both reload policies, releases (`peer.close()`) and sessions that
drop between live pages. Its rules (T1–T14) and why each exists are in
`docs/DESIGN.md` ("Window tree"). The code is `treeStep` in
`src/core/tree/`, one branch per action (table below), and
`src/core/tree/model/` explores it against this module as
`src/core/model/` does for `Iwpc.tla`.

The tree is a root `r`, its children `a` (and `b` when `HasB`), and `a`'s
child `g`. Each edge is one iwpc session, abstracted to what `Iwpc.tla`
proves about it (E1 ordered delivery and nothing read after the end is
noticed; E2 each side eventually notices the other page's end, without
telling a reload from a close; E3 a call settles when answered or when its
session's end is noticed; E4 a session between live pages may drop,
losing what was in flight, and then comes back to the same pages or each
side gives up). A separate module because one edge in
`Iwpc.tla` is 10^5 to 5·10^5 states and three edges in one module would
be their product; here each config is under 2·10^5.

A page that ends forgets its part in requests, the children it forwarded
to and its children's answers: the next page starts with none of it. A
part that is let go (released, or its parent's page ended) leaves nothing
behind either. A window answers yes in the same step that makes it ready
(its own yes, a child's yes, a child that closed or whose end it
noticed), in request order; there is no separate step for it. Only a
window passing a request down records its children's answers; the asking
window acts on its target's answer and keeps nothing.

Environment: the user opens windows (once each), calls, asks or forces a
close of a child, reloads (`Reloaders`), closes or crashes windows
(`Enders`) and releases edges (`Releasers`: the parent's or the child's
side of the edge to that window); a page's goodbye to each child may be
lost; a session may drop (`MaxDrops`) and come back. None of the user's
steps is fair, nor are drops and reconnects; the give-up timers of a
dropped session are. The protocol's steps (noticing, delivering, answering,
re-adopting, the orphan timer, the cascade) are weakly fair; a window's
answer to a close request is fair (its handler or its timeout answers).

| config                                    | b   | bound | reload policy | reloaders        | requests      | forced | calls to | releasers | drops | distinct states | depth | TLC time |
| ----------------------------------------- | --- | ----- | ------------- | ---------------- | ------------- | ------ | -------- | --------- | ----- | --------------- | ----- | -------- |
| `TreeClose.cfg`                           | no  | a, g  | close         | r                | 1 on a        | both   | a        | none      | 0     | 22,760          | 20    | 8 s      |
| `TreeKeep.cfg`                            | no  | a, g  | keep          | r                | 1 on a        | both   | a        | none      | 0     | 35,230          | 22    | 11 s     |
| `TreeSiblings.cfg`                        | yes | a, g  | close         | r                | 1 on a        | asked  | b        | none      | 0     | 46,933          | 22    | 23 s     |
| `TreeUnbound.cfg`                         | no  | a     | close         | r                | 1 on a        | both   | g        | none      | 0     | 6,438           | 16    | 3 s      |
| `TreeChildReload.cfg`                     | no  | a, g  | close         | a                | 1 on a        | both   | g        | none      | 0     | 28,061          | 21    | 9 s      |
| `TreeKeepChildReload.cfg`                 | no  | a, g  | keep          | a                | 1 on a        | both   | g        | none      | 0     | 46,268          | 23    | 14 s     |
| `TreeTwoRequests.cfg`                     | no  | a, g  | close         | none             | 2, on a and g | asked  | none     | none      | 0     | 54,399          | 25    | 30 s     |
| `TreeRelease.cfg`                         | no  | a, g  | close         | r                | 1 on a        | both   | a        | a         | 0     | 117,612         | 23    | 30 s     |
| `TreeReleaseReload.cfg`                   | no  | a, g  | close         | a                | 1 on a        | both   | a        | a         | 0     | 165,459         | 24    | 50 s     |
| `TreeReleaseLeaf.cfg`                     | no  | a, g  | close         | r                | 1 on a        | asked  | none     | g         | 0     | 57,181          | 21    | 14 s     |
| `TreeDrops.cfg`                           | no  | a, g  | close         | r                | 1 on a        | asked  | none     | none      | 1     | 107,964         | 22    | 85 s     |
| `TreeDropsForced.cfg`                     | no  | a, g  | close         | r                | 1 on a        | forced | none     | none      | 1     | 20,417          | 17    | 17 s     |
| `TreeDropsUnbound.cfg`                    | no  | g     | close         | r                | 1 on a        | both   | none     | none      | 1     | 126,027         | 22    | 71 s     |
| `TreeDropsKeep.cfg`                       | no  | a, g  | keep          | r                | 1 on a        | asked  | none     | none      | 1     | 165,155         | 24    | 109 s    |
| `TreeReleaseDrops.cfg`                    | no  | a, g  | close         | r                | 1 on a        | forced | none     | a         | 1     | 81,716          | 20    | 25 s     |
| `deep/TreeDeepReloads.cfg` (nightly)      | no  | a, g  | keep          | r, a (2 reloads) | 1 on a        | both   | a, g     | none      | 0     | 925,324         | 29    | 872 s¹   |
| `deep/TreeDeepRequests.cfg` (nightly)     | no  | a, g  | keep          | r                | 2, on a and g | asked  | none     | none      | 0     | 846,818         | 30    | 1,465 s¹ |
| `deep/TreeDeepDrops.cfg` (nightly)        | no  | a, g  | close         | r                | 1 on a        | asked  | a        | none      | 1     | 222,284         | 23    | 270 s    |
| `deep/TreeDeepDropsUnbound.cfg` (nightly) | no  | g     | close         | r                | 1 on a        | both   | a        | none      | 1     | 259,034         | 23    | 129 s    |
| `deep/TreeDeepDropsKeep.cfg` (nightly)    | no  | a, g  | keep          | r                | 1 on a        | both   | a        | none      | 1     | 394,728         | 25    | 492 s    |

`Enders` is r, a, g except where a config's comment says otherwise; one
reload at most (`MaxReloads = 1`). Depths are from a one-worker run, or
equal to the explorer's depth (`src/core/tree/model/`): TLC with several
workers can report one more. ¹ Timed with one worker.

| property              | kind      | mutant (`tree/mutants/`)                                                                  | counterexample                                                                                            |
| --------------------- | --------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| RefusalClosesNothing  | invariant | `MutantPartialClose`: after a refusal, those who said yes close                           | the root's page ends mid-request, a refuses, g (still asked) says yes and the release closes it           |
| NoUnaskedClose        | invariant | `MutantOpenWhileHeld`: a window being asked opens a child                                 | a accepts, opens g, says yes; the commit closes a and the binding closes g, never asked                   |
| ClosingSetOnly        | invariant | `MutantCloseUnbound`: the close goes to unbound children too                              | a forced close of a closes its unbound child g                                                            |
| LeavesFirst           | invariant | `MutantTopDown`: close before the children told to close                                  | a closes while g, told to close, is still open                                                            |
| CascadeCloses         | liveness  | `MutantTrustGoodbye`: a bound child closes only when told                                 | the root closes, its goodbye is lost, bound a stays open                                                  |
| CallsSettle           | liveness  | `MutantDropCalls`: forget a child that reported `closed` without rejecting the call to it | the root's call to a stays pending after a closes                                                         |
| RequestCompletes      | liveness  | `MutantGoneBlocks`: wait for an answer from a child that is gone                          | g closes while asked; a waits for ever                                                                    |
| HeldReleased          | liveness  | `MutantKeepHeld`: keep the holds of a parent page that ended                              | the root reloads mid-request; a stays held for ever                                                       |
| OrphanResolves        | liveness  | `MutantNoOrphanTimer`: no timer for a waiting child                                       | (keep) the root closes, its goodbye is lost, a waits for a tab that never comes back                      |
| ForcedCloseCloses     | liveness  | `MutantForcedEndsWithPage`: a forced close ends with the target's page                    | a forced close of a; a reloads before the close arrives and is re-adopted; the request ends, a stays open |
| ReleaseRespected      | invariant | `MutantReleaseIgnored`: the child reads `unlink` and stays bound                          | the root releases a, a ignores it; the root's page ends and a closes                                      |
| ReleaseRespected      | invariant | `MutantReleaseCloses`: the next page of a child released between its pages is closed      | a reloads; the root releases it; a's next page links and is closed instead of told (second half)          |
| ReleaseReaches        | liveness  | `MutantReleaseForgotten`: a release between the child's pages is forgotten                | a reloads; the root releases it before a's next page links; the next page is taken back, bound            |
| ReleaseReaches        | liveness  | `MutantReleaseUnsaid`: a session that comes back to the same page carries no `unlink`     | the session to a drops; the root releases it; the session comes back and a stays bound                    |
| NoCloseWhileReachable | invariant | `MutantDropIsEnd`: a dropped session is read as the parent's page end                     | the session to a drops while the root lives; a takes it for the root's end and closes                     |
| EdgeConverges         | liveness  | `MutantNoGiveUp`: no give-up timer for a dropped session                                  | the session to a drops and never comes back; both sides wait for ever                                     |

`ReleaseRespected` says two things: a child whose `unlink` reached it is
never lost, and a child is never lost while the page that released it
lives, unless it gave up on its parent (a dropped session that did not
come back: then it closes if bound, as without a release). The second
half is checked by `ReleaseReaches`: while that page and the child's
page live, the child learns of the release (or gives up, or is no longer
the parent's child). A release may come while the child is between
pages (its page ended, its next one not linked yet) or while the session
is down: the model's `rel` remembers which parent page released it, the
next page that links gets `unlink` only (`ReadoptReleased`), and a
session that comes back carries `unlink` (`Reconnect`). The memory is
bounded: once the child cannot come back to the page that released it
(`CanReturn`: it is not waiting for its next page, nor up to that page),
the page may forget the release (`ForgetRelease`, not fair); a page of
the child that links later is a new root. The shell forgets it after
twice the child's adopt timeout and 5 s.

Two rules were added in advance and then checked by removing them: without
T7 (a refusal whose page ended is void) `RefusalClosesNothing` fails in six
of the seven configs; without T5 (a child re-joining a window in a request
is asked) `RequestCompletes` fails in `TreeKeepChildReload`. TLC found
two more on the first run, both now in T11: a forced close racing its
target's reload, re-adopted before the parent noticed the old page's end,
and a second request on a window that a first request closed; each left a
request open for ever (`RequestCompletes`, `TreeChildReload` and
`TreeTwoRequests`). The fix for the first was later changed on review: a
forced close now follows the window to its new page (ForcedCloseCloses).
The orphan timer runs only while the parent's page is gone or reloading: a
live parent answers a reconnecting child (R19).

### The code against the tree model

`src/core/tree/model/explorer.ts` runs the real `treeStep` in every
window of the model's tree, composed with an environment that offers
exactly the model's environment actions, and searches every config's
state space. It checks the six invariants in every state, the eight
liveness properties by an SCC check under the model's weak fairness, that
the code decides a close or a cascade exactly when the model enables it
(`Conformance`), and that the explored states map onto exactly TLC's
distinct-state count and depth (`TREE_CONFIGS` in
`src/core/tree/model/configs.ts`). Every mutant above, as a wrapper around
`treeStep` or (opening while held, dropping calls, no orphan timer) as
what the shell would get wrong, is caught.
`src/core/tree/model/conformance.test.ts` runs two configs and all
mutants in `pnpm test`, every config in `pnpm test:model`, the deep
configs in `pnpm test:model:deep`.

| action                               | `treeStep` event (window)                              | effects                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Open(w)`                            | `parentLinked` (w), then `childLinked` (its parent)    | the shell refuses `open()` while `isHeld` (T4)                                                                                                                       |
| `Call(w)`, `Respond(w)`              | none: the edge's own session (`Iwpc.tla`)              |                                                                                                                                                                      |
| `End(w)`, `Reload(w)`                | none: the page ends; the shell posts the goodbye       | `$/bye` on `pagehide` (`gone` only when the window is known to close)                                                                                                |
| `Load(w)`                            | `resumedTreeState` (the edge as the last page left it) | arm the adopt timer, or close (bound to a parent that is gone)                                                                                                       |
| `ChildDetect(c)`                     | `parentEnded` (c)                                      | release its parts (tell the children asked), then wait, close or become a root                                                                                       |
| `ParentDetect(c)`                    | `childEnded` (parent)                                  | end requests on c that are not forced; arm the give-up timer of forced ones                                                                                          |
| `Readopt(c)`                         | `parentLinked` (c), then `childLinked` (parent)        | requests on the old page end (`reloaded`) unless forced; the child rejoins (T5); a child this page released between its pages gets `unlink` only (`ReadoptReleased`) |
| `OrphanTimeout(c)`                   | `timer` `adopt` (c)                                    | close (bound) or become a root                                                                                                                                       |
| `Cascade(c)`                         | none: the `closeSelf` effect of a lost window          | the shell closes the window                                                                                                                                          |
| `Request(k, t, f)`                   | `request`                                              | `$/tree` `ask` (or `close`, forced) to t                                                                                                                             |
| `DeliverDown(c)`                     | `received` from `parent` (c)                           | ask: pass it to bound children, ask the user; close: pass it on; release: let go                                                                                     |
| `Decide(k, w, y)`                    | `decide` (`onCloseRequest` or its timeout)             | no: tell the parent; yes: answer yes once every child asked agrees                                                                                                   |
| `CloseLeaf(k, w)`                    | none: the `closeSelf` effect of a window told to close | the shell posts `closed` to the parent and closes the window                                                                                                         |
| `DeliverUp(c)`                       | `received` from c (parent)                             | yes/no at the origin: close or release; elsewhere record it; closed: drop the edge                                                                                   |
| `ForcedGiveUp(k)`                    | `timer` `forcedGiveUp`                                 | settle `closed: true`; the window is still told to close if it comes back                                                                                            |
| (the model's `AnswerYes`, folded in) | part of `decide`, `received`, `childEnded`             | `$/tree` `yes` to the parent, in request order                                                                                                                       |
| `ParentRelease(c)`                   | `releaseChild` (parent)                                | `unlink` to c; its requests on c end `released`; waiting parts count it as a no; also between c's pages (its next page is told)                                      |
| `ChildRelease(c)`                    | `releaseParent` (c)                                    | `unlink` to the parent; c is a root; its own asks end `released`                                                                                                     |
| `ForgetRelease(c)`                   | `childForgotten` (parent)                              | the edge of a released child that cannot come back is removed, with its done requests                                                                                |
| `DeliverUnlink(c)`                   | `received` `unlink` from `parent` (c)                  | c is a root with its subtree                                                                                                                                         |
| `DeliverUnlinkUp(c)`                 | `received` `unlink` from c (parent)                    | as `ParentRelease`, nothing sent                                                                                                                                     |
| `Drop(c)`                            | `childSession` down (parent), `parentSession` down (c) | the edge is unreachable; arm the give-up timers                                                                                                                      |
| `Reconnect(c)`                       | `childSession` up (parent), `parentSession` up (c)     | parent: `sync`, then what c has not answered; c: its answers again                                                                                                   |
| `DeliverSync(c)`                     | `received` `sync` from `parent` (c)                    | let go of parts the parent no longer has                                                                                                                             |
| `ChildGiveUp(c)`                     | `timer` `parentGiveUp` (c)                             | close (bound) or become a root                                                                                                                                       |
| `ParentGiveUp(c)`                    | `timer` `childGiveUp` (parent)                         | drop c; requests on it end `unreachable` (forced ones wait as after its end)                                                                                         |

## What this does not cover

- Payload content, schema validation, and the parser (tested, not modelled).
- **More than one child per parent.** Not modelled: the peers of one
  `createIwpc` share no protocol state (each has its own `step` state, epoch,
  transports, timers, calls and handlers; what they share is `serve`, the
  options and the instance's peer set), so each parent–child pair is this
  model on its own. `src/isolation.test.ts` checks it on the code: a child's
  observable trace is identical with and without seeded noise from its
  siblings (calls, aborts, transport loss, dispose, duplicated and hostile
  messages, `$/bye`, `$/connect`), with one shared `serve`. Two parent peers
  attached to the _same_ window would break this (both answer its
  `$/connect`).
- **`bus()`.** Not in this model: a bus keeps no protocol state, so its
  guarantees are the platform's (`BroadcastChannel` delivers at most once to
  every other open channel object of the name, never to the sender, nothing
  after `close()`) plus `bus.ts`'s (validation on receipt, nothing dispatched
  or reported after `close()`). `src/bus.model.test.ts` checks them on the
  real `createBus` over every interleaving (8,228) of three emits, a close,
  and the deliveries and validations they cause, in any order. No ordering
  across senders is promised.
- Origin and `event.source` checks of the window handshake (security, not
  ordering): tested in `connect/window.test.ts` and in real browsers; the
  threat model is in the package README.
- Real time: timeouts fire nondeterministically, so "too early" and "too late"
  are both explored but durations are not.
- Notifications other than `$/cancel` and `$/bye` (fire-and-forget; nothing
  to settle).
- A peer that does not follow the protocol, beyond one duplicated request,
  response or `$/cancel` or one lost message.
- Bounds: see the table; a pass covers these bounds, not every size. The
  `deep/` configs raise them (nightly).
- Without the heartbeat, a child that vanishes silently leaves the parent
  `connected` until its calls time out; the model allows that and
  HandshakeConverges counts it as "the child page is gone".
