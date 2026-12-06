-------------------------------- MODULE Iwpc --------------------------------
(***************************************************************************)
(* The iwpc v1 protocol: connection and call lifecycles of one parent      *)
(* peer and the child page it opened or embeds, as specified for           *)
(* packages/iwpc/src/core/ (step(state, event) -> [state, effects]).       *)
(*                                                                         *)
(* This model is the specification: core/ is written to mirror it.  Every  *)
(* action below is named for the step() event (or the environment event)  *)
(* it corresponds to; README.md has the mapping table.                     *)
(*                                                                         *)
(* Abstractions                                                            *)
(*  - Payloads and schema validation are abstract: a response is just a    *)
(*    response (ok and error settle a call the same way).                  *)
(*  - Timers are implicit: a timer is armed exactly while the action it    *)
(*    fires is enabled (a call is pending, the child is handshaking).      *)
(*  - The child page reloads (new epoch) up to MaxEpoch - 1 times and can  *)
(*    vanish for good.  The parent page reloads up to MaxParentEpoch - 1   *)
(*    times; the new parent page attaches to the same child window again   *)
(*    (the case where the two loads could interfere).                      *)
(*  - Either page can be frozen into the back/forward cache and restored   *)
(*    (MaxFreezes in all).  A frozen page runs no code and receives        *)
(*    nothing; it may stay frozen for good (evicted, never restored).      *)
(*  - A "link" is one session transport: one MessageChannel, or one        *)
(*    per-epoch BroadcastChannel (rule R1 in README.md).  Each accepted    *)
(*    $/connect creates a fresh link.  Messages on a link are FIFO per     *)
(*    direction.                                                           *)
(*  - The handshake path (window.postMessage, or the broadcast handshake   *)
(*    channel) is FIFO per child page but unordered across child pages:    *)
(*    a $/connect from an old page may arrive after one from a new page.   *)
(*    A result posted by the parent reaches the child page that is alive   *)
(*    and not frozen when it is posted, whichever epoch it answers.        *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    MaxEpoch,      \* child page loads in one behaviour (1 = the child never reloads)
    MaxParentEpoch,\* parent page loads in one behaviour (1 = the parent never reloads)
    MaxAttempts,   \* $/connect attempts one child page may start
    MaxSends,      \* times one attempt is posted (first post + retries)
    ParentCalls,   \* calls each parent page makes
    ChildCalls,    \* calls each child page makes
    MaxFaults,     \* session messages lost or duplicated in one behaviour
    MaxFreezes,    \* back/forward-cache freezes (either page) in one behaviour
    Heartbeat,     \* roles whose peer runs the $/ping heartbeat (a dead link or peer is then eventually noticed)
    PinChild,      \* TRUE: the parent serves only the first child page it accepted (sandboxed iframes)
    \* Mutation switches.  All FALSE is the protocol; each TRUE removes one rule
    \* so that check.sh --mutants can show the property guarding it fails.
    MutantNoPendingGuard,   \* a response settles a call that is no longer pending
    MutantSharedChannel,    \* session traffic of every epoch on one channel (the draft broadcast design)
    MutantNoEpochInIds,     \* child call ids lack the page epoch
    MutantNoTimeout,        \* calls have no timeout
    MutantDisposeKeepsWork, \* dispose leaves pending calls and running handlers in place
    MutantNoHeal,           \* a connected child ignores a $/connect result that is not its own
    MutantKeepOldLink,      \* accepting a new $/connect leaves the previous link open
    MutantAbortTwice,       \* a handler's signal is aborted without checking it already was
    MutantCancelReplies,    \* $/cancel is answered at once and again when the handler settles
    MutantNoRequestMemory,  \* the callee drops a repeated request id only while its handler runs
    MutantFreezeKeepsSession, \* pagehide/pageshow with persisted do nothing (the session is kept)
    MutantNoPin,            \* a pinned parent accepts $/connect from any child page
    MutantSharedIdSpace,    \* $/connect ids and call ids are drawn from one space
    MutantTimeoutNoCancel,  \* a call's timeout sends no $/cancel
    MutantSilentHeartbeat,  \* a heartbeat timeout ends the session without telling the other side
    MutantReconnectGivesUp, \* a reconnecting child closes when its handshake timer fires
    MutantNoReady           \* the parent is connected as soon as it accepts a $/connect (no $/ready)

ASSUME
    /\ MaxEpoch \in Nat \ {0}
    /\ MaxParentEpoch \in Nat \ {0}
    /\ MaxAttempts \in Nat \ {0}
    /\ MaxSends \in Nat \ {0}
    /\ ParentCalls \in Nat
    /\ ChildCalls \in Nat
    /\ MaxFaults \in Nat
    /\ MaxFreezes \in Nat
    /\ Heartbeat \subseteq {"parent", "child"}
    /\ PinChild \in BOOLEAN

Roles == {"parent", "child"}
Other(r) == IF r = "parent" THEN "child" ELSE "parent"

Epochs == 1..MaxEpoch
\* Every accepted $/connect consumes one posted $/connect, so this bounds links.
MaxLinks == MaxEpoch * MaxAttempts * MaxSends
Links == 1..MaxLinks
\* Ghost identity of every call ever issued, never reused (not a wire id).
MaxUid == MaxParentEpoch * ParentCalls + MaxEpoch * ChildCalls
Uids == 1..MaxUid

NumSlots(r) == IF r = "parent" THEN ParentCalls ELSE ChildCalls
Slots(r) == 1..NumSlots(r)

PeerStates == {"connecting", "connected", "reconnecting", "closed"}
Outcomes == {"none", "ok", "timeout", "abort", "lost", "disposed"}

NoId == <<0, 0>>
NoCall == [st |-> "idle", id |-> NoId, uid |-> 0, sess |-> 0,
           how |-> "none", resp |-> 0, n |-> 0]

VARIABLES
    \* --- environment: the pages ---
    epoch,      \* epoch of the live child page load
    pageAlive,  \* FALSE once the child window is gone for good
    pepoch,     \* epoch of the live parent page load
    frozen,     \* [Roles -> BOOLEAN]  the page is in the back/forward cache
    freezes,    \* freezes so far
    \* --- peer state, one per role (what step() keeps in PeerState) ---
    st,         \* [Roles -> PeerStates]
    link,       \* [Roles -> 0..MaxLinks]  current session link; 0 = none
    calls,      \* [r -> [Slots(r) -> call record]]  outbound calls
    issued,     \* [Roles -> Nat]  call counter (wire id counter) of this page
    handlers,   \* [Roles -> SUBSET handler record]  inbound requests being handled
    seen,       \* [Roles -> SUBSET id]  request ids started in the current session (R12)
    attempt,    \* child: current $/connect attempt of this page
    sends,      \* child: times the current attempt has been posted
    accepted,   \* parent: the ConnectId of the $/connect it last accepted
    pinned,     \* parent (PinChild): epoch of the child page it serves; 0 = none yet
    \* --- network ---
    open,       \* links whose two ends are both still open
    nextLink,   \* id of the next link the parent creates
    hs,         \* [Epochs -> Seq(ConnectId)]  $/connect in flight, per sending page
    hsBack,     \* Seq([cid, link])  $/connect results in flight to the live child page
    held,       \* links whose port the live child page has taken (from a result)
    chan,       \* [Links -> [Roles -> Seq(message)]]  chan[g][r]: in flight to r on link g
    \* --- ghosts (for properties only; no code holds them) ---
    nextUid,    \* next call uid
    aborts,     \* [Uids -> Nat]  times the handler of that call had its signal aborted
    answers,    \* [Uids -> Nat]  responses the callee sent for that call
    runs,       \* [Uids -> Nat]  handlers the callee started for that call
    loud,       \* [Roles -> BOOLEAN]  the peer sent something while closed
    faults,     \* session messages lost or duplicated so far
    firstPage,  \* (PinChild) epoch of the first child page this parent page accepted
    quit,       \* the live child page closed itself while reconnecting (its handshake timer)
    lostOn      \* <<link, type>> of every session message lost (a fault)

vars == <<epoch, pageAlive, pepoch, frozen, freezes, st, link, calls, issued,
          handlers, seen, attempt, sends, accepted, pinned, open, nextLink, hs,
          hsBack, held, chan, nextUid, aborts, answers, runs, loud, faults, firstPage,
          quit, lostOn>>

\* Variables no peer action touches (the pages, the fault budget, the ghost pin).
envVars == <<epoch, pageAlive, pepoch, frozen, freezes, faults, firstPage, quit, lostOn>>

-----------------------------------------------------------------------------
(* Helpers *)

Msg(t, id, uid, g) == [t |-> t, id |-> id, uid |-> uid, sess |-> g]

\* Post m toward `to` on link g.  A closed port, or a link whose other end is
\* gone, drops it.  (The draft's shared BroadcastChannel never drops.)
Post(ch, g, to, m) ==
    IF g \in Links /\ (MutantSharedChannel \/ g \in open)
    THEN [ch EXCEPT ![g][to] = Append(@, m)]
    ELSE ch

Pop(ch, g, r) == [ch EXCEPT ![g][r] = Tail(@)]

Settled(c, how, resp) ==
    [c EXCEPT !.st = "settled", !.how = how, !.resp = resp, !.n = @ + 1]

\* r's call table after rejecting every pending call with `how`.
RejectAll(r, how) ==
    [k \in Slots(r) |-> IF calls[r][k].st = "pending"
                        THEN Settled(calls[r][k], how, 0)
                        ELSE calls[r][k]]

\* The abort ghost after r fires the signal of every in-flight handler.
AbortAll(r) ==
    [u \in Uids |->
        IF \E h \in handlers[r] : h.uid = u /\ (~h.aborted \/ MutantAbortTwice)
        THEN aborts[u] + 1
        ELSE aborts[u]]

\* Wire id of r's n-th call: "<epoch>:<n>".  Parent epochs are written
\* <<0, pepoch>> so that they never equal a child epoch.
IdOf(r, n) ==
    IF r = "parent" THEN <<0, pepoch, n>>
    ELSE <<IF MutantNoEpochInIds THEN 0 ELSE epoch, n>>

\* The id of a child page's $/connect attempt (rule R3).  It is never the id
\* of a call (rule R16): call ids are pairs, attempt ids are triples.
ConnectId(e, a) == IF MutantSharedIdSpace THEN <<e, a>> ELSE <<e, a, 0>>

Loud(r) == [loud EXCEPT ![r] = @ \/ st[r] = "closed"]

\* Page r runs code: it is not frozen (and, for the child, not gone).
Runs(r) == ~frozen[r] /\ (r = "child" => pageAlive)

\* step() acts on a session message only from the peer's current transport,
\* and only while connected.
Readable(r, g) == MutantSharedChannel \/ g = link[r]

\* The other side is not on r's link: no $/ping answer will ever come.
PeerAway(r) == ~(st[Other(r)] = "connected" /\ link[Other(r)] = link[r])

\* The parent has offered link[parent] with a $/connect result and waits for
\* the child's $/ready on it (rule R20).  It is not connected until then.
Offered == st["parent"] \in {"connecting", "reconnecting"} /\ link["parent"] # 0

\* A $/ready from the child is next on the parent's offered link g.
ReadyNext(g) ==
    /\ chan[g]["parent"] # <<>>
    /\ Head(chan[g]["parent"]).t = "ready"
    /\ g = link["parent"]
    /\ Offered
Acceptable(r, g) == Readable(r, g) /\ st[r] = "connected"

\* A message on link g reaches r only once r holds g's port: the parent
\* holds every link it creates; the child only those whose result it took.
\* Until then the port queues what was posted on it.
HasMsg(r, g) ==
    /\ chan[g][r] # <<>>
    /\ r = "child" => (g \in held \/ MutantSharedChannel)

\* A request id the callee has already started in this session (R12).  The
\* mutant remembers only ids whose handler still runs.
Repeated(r, id) ==
    IF MutantNoRequestMemory THEN \E h \in handlers[r] : h.id = id
    ELSE id \in seen[r]

\* The session of r ends: pending calls rejected with `how`, in-flight
\* handlers aborted and forgotten, the request memory cleared, the link
\* closed.  Leaves st to the caller.
EndSession(r, how) ==
    /\ calls' = [calls EXCEPT ![r] = RejectAll(r, how)]
    /\ aborts' = AbortAll(r)
    /\ handlers' = [handlers EXCEPT ![r] = {}]
    /\ seen' = [seen EXCEPT ![r] = {}]
    /\ open' = open \ {link[r]}
    /\ link' = [link EXCEPT ![r] = 0]

\* The child starts a fresh $/connect attempt, or gives up when the model's
\* attempt budget is spent (a bound, not a protocol rule).  `next` is its
\* status when an attempt is left.
NextAttempt(next) ==
    IF attempt < MaxAttempts
    THEN /\ st' = [st EXCEPT !["child"] = next]
         /\ attempt' = attempt + 1
         /\ sends' = 0
    ELSE /\ st' = [st EXCEPT !["child"] = "closed"]
         /\ UNCHANGED <<attempt, sends>>

NewAttempt == NextAttempt("reconnecting")

\* A session ends because the transport or the peer is gone.  The parent
\* waits for a new $/connect; the child starts a new attempt.
LoseSession(r) ==
    /\ EndSession(r, "lost")
    /\ IF r = "parent"
       THEN /\ st' = [st EXCEPT !["parent"] = "reconnecting"]
            /\ UNCHANGED <<attempt, sends>>
       ELSE NewAttempt

-----------------------------------------------------------------------------
Init ==
    /\ epoch = 1
    /\ pageAlive = TRUE
    /\ pepoch = 1
    /\ frozen = [r \in Roles |-> FALSE]
    /\ freezes = 0
    /\ st = [r \in Roles |-> "connecting"]
    /\ link = [r \in Roles |-> 0]
    /\ calls = [r \in Roles |-> [k \in Slots(r) |-> NoCall]]
    /\ issued = [r \in Roles |-> 0]
    /\ handlers = [r \in Roles |-> {}]
    /\ seen = [r \in Roles |-> {}]
    /\ attempt = 1
    /\ sends = 0
    /\ accepted = NoId
    /\ pinned = 0
    /\ open = {}
    /\ nextLink = 1
    /\ hs = [e \in Epochs |-> <<>>]
    /\ hsBack = <<>>
    /\ held = {}
    /\ chan = [g \in Links |-> [r \in Roles |-> <<>>]]
    /\ nextUid = 1
    /\ aborts = [u \in Uids |-> 0]
    /\ answers = [u \in Uids |-> 0]
    /\ runs = [u \in Uids |-> 0]
    /\ loud = [r \in Roles |-> FALSE]
    /\ faults = 0
    /\ firstPage = 0
    /\ quit = FALSE
    /\ lostOn = {}

-----------------------------------------------------------------------------
(* step() events: caller side *)

\* call: the user calls a procedure while connected.  Sends the request.
Call(r) ==
    /\ Runs(r)
    /\ st[r] = "connected"
    /\ issued[r] < NumSlots(r)
    /\ LET k == issued[r] + 1
           id == IdOf(r, k)
       IN /\ calls' = [calls EXCEPT ![r][k] =
                 [st |-> "pending", id |-> id, uid |-> nextUid, sess |-> link[r],
                  how |-> "none", resp |-> 0, n |-> 0]]
          /\ chan' = Post(chan, link[r], Other(r), Msg("req", id, nextUid, link[r]))
    /\ issued' = [issued EXCEPT ![r] = @ + 1]
    /\ nextUid' = nextUid + 1
    /\ loud' = Loud(r)
    /\ UNCHANGED <<envVars, st, link, handlers, seen, attempt, sends, accepted,
                   pinned, open, nextLink, hs, hsBack, held, aborts, answers, runs>>

\* call while not connected: rejected at once with IwpcConnectionLostError
\* (rule R5).  Nothing is sent and nothing stays pending.
CallWhileDisconnected(r) ==
    /\ Runs(r)
    /\ st[r] # "connected"
    /\ UNCHANGED vars

\* callTimeout: the call's timer fires.  Rejects locally and, like an abort,
\* sends $/cancel so the callee's handler stops (rule R17).
CallTimeout(r, k) ==
    /\ ~MutantNoTimeout
    /\ Runs(r)
    /\ calls[r][k].st = "pending"
    /\ calls' = [calls EXCEPT ![r][k] = Settled(@, "timeout", 0)]
    /\ IF MutantTimeoutNoCancel
       THEN UNCHANGED <<chan, loud>>
       ELSE /\ chan' = Post(chan, link[r], Other(r), Msg("cancel", calls[r][k].id, 0, link[r]))
            /\ loud' = Loud(r)
    /\ UNCHANGED <<envVars, st, link, issued, handlers, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid,
                   aborts, answers, runs>>

\* abort: the call's AbortSignal fires.  Rejects locally, sends $/cancel.
CallAbort(r, k) ==
    /\ Runs(r)
    /\ calls[r][k].st = "pending"
    /\ calls' = [calls EXCEPT ![r][k] = Settled(@, "abort", 0)]
    /\ chan' = Post(chan, link[r], Other(r), Msg("cancel", calls[r][k].id, 0, link[r]))
    /\ loud' = Loud(r)
    /\ UNCHANGED <<envVars, st, link, issued, handlers, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid, aborts,
                   answers, runs>>

\* inbound response (success or error): settles the pending call with that id;
\* an unknown, late or duplicate id is ignored.
RecvResponse(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "res"
    /\ Acceptable(r, g)
    /\ LET m == Head(chan[g][r])
           match == {k \in Slots(r) :
                        /\ calls[r][k].id = m.id
                        /\ \/ calls[r][k].st = "pending"
                           \/ MutantNoPendingGuard /\ calls[r][k].st = "settled"}
       IN calls' = IF match = {} THEN calls
                   ELSE LET k == CHOOSE x \in match : TRUE
                        IN [calls EXCEPT ![r][k] = Settled(@, "ok", m.uid)]
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<envVars, st, link, issued, handlers, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid, aborts,
                   answers, runs, loud>>

-----------------------------------------------------------------------------
(* step() events: callee side *)

\* inbound request with an id not yet started in this session: start the
\* handler and remember the id (R12).
RecvRequest(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "req"
    /\ Acceptable(r, g)
    /\ ~Repeated(r, Head(chan[g][r]).id)
    /\ LET m == Head(chan[g][r])
       IN /\ handlers' = [handlers EXCEPT ![r] = @ \cup
                            {[id |-> m.id, uid |-> m.uid, sess |-> m.sess, aborted |-> FALSE]}]
          /\ seen' = [seen EXCEPT ![r] = @ \cup {m.id}]
          /\ runs' = [runs EXCEPT ![m.uid] = @ + 1]
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<envVars, st, link, calls, issued, attempt, sends, accepted,
                   pinned, open, nextLink, hs, hsBack, held, nextUid, aborts, answers,
                   loud>>

\* inbound request whose id was already started in this session (running or
\* answered): dropped, nothing sent (R12).
RecvRequestRepeated(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "req"
    /\ Acceptable(r, g)
    /\ Repeated(r, Head(chan[g][r]).id)
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   sends, accepted, pinned, open, nextLink, hs, hsBack, held, nextUid,
                   aborts, answers, runs, loud>>

\* handlerSettled: the handler returned or threw.  Exactly one response is
\* sent per request, also when it was cancelled (rule R6).
HandlerSettles(r) ==
    /\ Runs(r)
    /\ \E h \in handlers[r] :
        /\ handlers' = [handlers EXCEPT ![r] = @ \ {h}]
        /\ chan' = Post(chan, link[r], Other(r), Msg("res", h.id, h.uid, link[r]))
        /\ answers' = [answers EXCEPT ![h.uid] = @ + 1]
    /\ loud' = Loud(r)
    /\ UNCHANGED <<envVars, st, link, calls, issued, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid, aborts,
                   runs>>

\* inbound $/cancel: abort the signal of the running handler with that id,
\* once.  Unknown or finished ids are a no-op.
RecvCancel(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "cancel"
    /\ Acceptable(r, g)
    /\ LET m == Head(chan[g][r])
           hit == {h \in handlers[r] : h.id = m.id /\ (~h.aborted \/ MutantAbortTwice)}
       IN IF hit = {}
          THEN /\ chan' = Pop(chan, g, r)
               /\ UNCHANGED <<handlers, aborts, answers, loud>>
          ELSE LET h == CHOOSE x \in hit : TRUE
               IN /\ handlers' = [handlers EXCEPT ![r] =
                                    (@ \ {h}) \cup {[h EXCEPT !.aborted = TRUE]}]
                  /\ aborts' = [aborts EXCEPT ![h.uid] = @ + 1]
                  /\ IF MutantCancelReplies
                     THEN /\ chan' = Post(Pop(chan, g, r), link[r], Other(r),
                                          Msg("res", h.id, h.uid, link[r]))
                          /\ answers' = [answers EXCEPT ![h.uid] = @ + 1]
                          /\ loud' = Loud(r)
                     ELSE /\ chan' = Pop(chan, g, r)
                          /\ UNCHANGED <<answers, loud>>
    /\ UNCHANGED <<envVars, st, link, calls, issued, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid, runs>>

-----------------------------------------------------------------------------
(* step() events: session end *)

\* inbound $/bye on the current link (R9).  "bye" means the sending page is
\* leaving for good; "byeS" (`$/bye` with `suspended: true`) that it went
\* into the back/forward cache and may come back (R13).  The parent waits
\* for the child to come back, except that a pinned parent closes on a
\* final bye (R14: no other page may take the session).  The child closes
\* on a final bye and starts a new attempt on a suspended one.
RecvBye(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t \in {"bye", "byeS"}
    /\ Acceptable(r, g)
    /\ EndSession(r, "lost")
    /\ LET final == Head(chan[g][r]).t = "bye"
       IN IF r = "parent"
          THEN /\ st' = [st EXCEPT !["parent"] =
                            IF PinChild /\ final THEN "closed" ELSE "reconnecting"]
               /\ UNCHANGED <<attempt, sends>>
          ELSE IF final
               THEN /\ st' = [st EXCEPT !["child"] = "closed"]
                    /\ UNCHANGED <<attempt, sends>>
               ELSE NewAttempt
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<envVars, issued, accepted, pinned, nextLink, hs, hsBack, held,
                   nextUid, answers, runs, loud>>

\* inbound $/ready (parent) on the link it offered: the child has taken the
\* link, the session is confirmed and the parent is connected (R20).
RecvReady(g) ==
    /\ Runs("parent")
    /\ ReadyNext(g)
    /\ st' = [st EXCEPT !["parent"] = "connected"]
    /\ chan' = Pop(chan, g, "parent")
    /\ UNCHANGED <<envVars, link, calls, issued, handlers, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, hsBack, held, nextUid,
                   aborts, answers, runs, loud>>

\* any session message on a transport that is not current, or while not
\* connected: dropped (rule R2).
RecvStale(r, g) ==
    /\ Runs(r)
    /\ HasMsg(r, g)
    /\ ~Acceptable(r, g)
    /\ ~(r = "parent" /\ ReadyNext(g))
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   sends, accepted, pinned, open, nextLink, hs, hsBack, held, nextUid,
                   aborts, answers, runs, loud>>

\* dispose: the user disposes the peer (or the page goes away for good).
\* Sends $/bye, rejects every call with IwpcDisposedError, aborts every
\* handler.
Dispose(r) ==
    /\ Runs(r)
    /\ st[r] # "closed"
    /\ LET bye == IF link[r] # 0
                  THEN Post(chan, link[r], Other(r), Msg("bye", NoId, 0, link[r]))
                  ELSE chan
       IN chan' = bye
    /\ IF MutantDisposeKeepsWork
       THEN UNCHANGED <<calls, handlers, aborts>>
       ELSE /\ calls' = [calls EXCEPT ![r] = RejectAll(r, "disposed")]
            /\ aborts' = AbortAll(r)
            /\ handlers' = [handlers EXCEPT ![r] = {}]
    /\ seen' = [seen EXCEPT ![r] = {}]
    /\ open' = open \ {link[r]}
    /\ link' = [link EXCEPT ![r] = 0]
    /\ st' = [st EXCEPT ![r] = "closed"]
    /\ UNCHANGED <<envVars, issued, attempt, sends, accepted, pinned, nextLink,
                   hs, hsBack, held, nextUid, answers, runs, loud>>

\* transportClose: the transport reports it closed (the other end closed it or
\* its page is gone).  Not every browser reports this; see Heartbeat.
TransportClosed(r) ==
    /\ ~MutantSharedChannel
    /\ Runs(r)
    /\ st[r] = "connected"
    /\ link[r] \notin open
    /\ LoseSession(r)
    /\ UNCHANGED <<envVars, issued, accepted, pinned, nextLink, hs, hsBack, held, chan,
                   nextUid, answers, runs, loud>>

\* heartbeatTimeout: no valid $/ping answer in time.  Its timer runs for the
\* whole session, so it can fire whenever r is connected: spuriously, while
\* an answer is merely slow, and for certain (Fairness) when the other side is
\* not on this link.  r posts $/bye with `suspended: true` on the session it
\* ends, so that the other side, if it is merely slow, ends it too and the
\* two reconnect (R18); a heartbeat may run on one side only.
HeartbeatTimeout(r) ==
    /\ r \in Heartbeat
    /\ Runs(r)
    /\ st[r] = "connected"
    /\ chan' = IF MutantSilentHeartbeat THEN chan
               ELSE Post(chan, link[r], Other(r), Msg("byeS", NoId, 0, link[r]))
    /\ LoseSession(r)
    /\ UNCHANGED <<envVars, issued, accepted, pinned, nextLink, hs, hsBack, held,
                   nextUid, answers, runs, loud>>

-----------------------------------------------------------------------------
(* step() events: the back/forward cache *)

\* suspend: pagehide with `persisted` (the page goes into the back/forward
\* cache; environment Freeze).  A connected peer sends $/bye with
\* `suspended: true` and ends its session as on a lost transport; a
\* handshaking child stops its attempt.  Nothing of a session survives the
\* freeze (R13).  The parent keeps its status (a connected one becomes
\* `reconnecting`); the child stays (re)connecting with no attempt running.
\* The browser may close the frozen page's ports (the mutant relies on them).
Suspend(r) ==
    /\ freezes < MaxFreezes
    /\ Runs(r)
    /\ st[r] # "closed"
    /\ frozen' = [frozen EXCEPT ![r] = TRUE]
    /\ freezes' = freezes + 1
    /\ IF MutantFreezeKeepsSession
       THEN /\ open' = open \ {link[r]}
            /\ UNCHANGED <<st, link, calls, handlers, seen, aborts, chan, attempt, sends>>
       ELSE IF link[r] # 0
            THEN /\ chan' = Post(chan, link[r], Other(r), Msg("byeS", NoId, 0, link[r]))
                 /\ EndSession(r, "lost")
                 /\ st' = [st EXCEPT ![r] = IF @ = "connected" THEN "reconnecting" ELSE @]
                 /\ UNCHANGED <<attempt, sends>>
            ELSE UNCHANGED <<st, link, calls, handlers, seen, aborts, open, chan,
                             attempt, sends>>
    /\ UNCHANGED <<epoch, pageAlive, pepoch, faults, lostOn, firstPage, quit, issued, accepted,
                   pinned, nextLink, hs, hsBack, held, nextUid, answers, runs, loud>>

\* resume: pageshow with `persisted` (environment Restore).  A child that is
\* not connected starts a new $/connect attempt with a new id: the parent may
\* have accepted the old one while the child was frozen (R13).  The parent
\* waits as it was.
Resume(r) ==
    /\ frozen[r]
    /\ r = "child" => pageAlive
    /\ frozen' = [frozen EXCEPT ![r] = FALSE]
    /\ IF r = "child" /\ st["child"] \in {"connecting", "reconnecting"}
          /\ ~MutantFreezeKeepsSession
       THEN NextAttempt(st["child"])
       ELSE UNCHANGED <<st, attempt, sends>>
    /\ UNCHANGED <<epoch, pageAlive, pepoch, freezes, faults, lostOn, firstPage, quit, link,
                   calls, issued, handlers, seen, accepted, pinned, open,
                   nextLink, hs, hsBack, held, chan, nextUid, aborts, answers, runs,
                   loud>>

-----------------------------------------------------------------------------
(* step() events: handshake *)

\* connectTimer (child): post $/connect for the current attempt; first post
\* and every retry until the handshake timeout (rule R3).
ConnectRetry ==
    /\ Runs("child")
    /\ st["child"] \in {"connecting", "reconnecting"}
    /\ sends < MaxSends
    /\ hs' = [hs EXCEPT ![epoch] = Append(@, ConnectId(epoch, attempt))]
    /\ sends' = sends + 1
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   accepted, pinned, open, nextLink, hsBack, held, chan, nextUid,
                   aborts, answers, runs, loud>>

\* handshakeTimeout (child): no matching result in time.  The first
\* connection fails with IwpcHandshakeError; a child that is reconnecting
\* starts a new attempt instead, so that a parent that was unresponsive for
\* a while is found again (R19).
ChildHandshakeTimeout ==
    /\ Runs("child")
    /\ st["child"] \in {"connecting", "reconnecting"}
    /\ IF st["child"] = "connecting" \/ MutantReconnectGivesUp
       THEN /\ st' = [st EXCEPT !["child"] = "closed"]
            /\ quit' = (st["child"] = "reconnecting")
            /\ UNCHANGED <<attempt, sends>>
       ELSE /\ NextAttempt("reconnecting")
            /\ UNCHANGED quit
    /\ UNCHANGED <<epoch, pageAlive, pepoch, frozen, freezes, faults, lostOn, firstPage,
                   link, calls, issued, handlers, seen, accepted, pinned, open,
                   nextLink, hs, hsBack, held, chan, nextUid, aborts, answers, runs,
                   loud>>

\* handshakeTimeout (parent): open()/attach() saw no $/connect in time
\* (rule R4).
ParentHandshakeTimeout ==
    /\ Runs("parent")
    /\ st["parent"] = "connecting"
    /\ st' = [st EXCEPT !["parent"] = "closed"]
    \* A link it offered and the child may have taken gets a final $/bye (R20).
    /\ chan' = IF link["parent"] # 0
               THEN Post(chan, link["parent"], "child", Msg("bye", NoId, 0, link["parent"]))
               ELSE chan
    /\ open' = open \ {link["parent"]}
    /\ link' = [link EXCEPT !["parent"] = 0]
    /\ UNCHANGED <<envVars, calls, issued, handlers, seen, attempt, sends,
                   accepted, pinned, nextLink, hs, hsBack, held, nextUid,
                   aborts, answers, runs, loud>>

\* A pinned parent serves only the child page it accepted first (R14).
PinAllows(cid) == ~PinChild \/ MutantNoPin \/ pinned = 0 \/ cid[1] = pinned

\* inbound $/connect (parent), accepted: any id other than the one last
\* accepted (from the pinned page, if pinned).  Ends the current session,
\* opens a new link, replies with it.
RecvConnect(e) ==
    /\ Runs("parent")
    /\ hs[e] # <<>>
    /\ st["parent"] # "closed"
    /\ Head(hs[e]) # accepted
    /\ PinAllows(Head(hs[e]))
    /\ LET cid == Head(hs[e])
           g == nextLink
           reaches == pageAlive /\ ~frozen["child"]
       IN /\ hs' = [hs EXCEPT ![e] = Tail(@)]
          \* The link it leaves gets a suspended $/bye: a child still on it
          \* reconnects even if the result that would heal it is lost (R20).
          /\ chan' = IF link["parent"] # 0 /\ ~MutantNoReady
                     THEN Post(chan, link["parent"], "child",
                               Msg("byeS", NoId, 0, link["parent"]))
                     ELSE chan
          /\ calls' = [calls EXCEPT !["parent"] = RejectAll("parent", "lost")]
          /\ aborts' = AbortAll("parent")
          /\ handlers' = [handlers EXCEPT !["parent"] = {}]
          /\ seen' = [seen EXCEPT !["parent"] = {}]
          /\ open' = (IF MutantKeepOldLink THEN open ELSE open \ {link["parent"]})
                     \cup (IF reaches THEN {g} ELSE {})
          /\ link' = [link EXCEPT !["parent"] = g]
          /\ st' = [st EXCEPT !["parent"] =
                       IF MutantNoReady THEN "connected"
                       ELSE IF @ = "connected" THEN "reconnecting" ELSE @]
          /\ accepted' = cid
          /\ pinned' = IF PinChild /\ pinned = 0 THEN cid[1] ELSE pinned
          /\ firstPage' = IF PinChild /\ firstPage = 0 THEN cid[1] ELSE firstPage
          /\ nextLink' = nextLink + 1
          /\ hsBack' = IF reaches THEN Append(hsBack, [cid |-> cid, link |-> g])
                       ELSE hsBack
    /\ UNCHANGED <<epoch, pageAlive, pepoch, frozen, freezes, faults, lostOn, quit, issued,
                   attempt, sends, held, nextUid, answers, runs, loud>>

\* inbound $/connect (parent), ignored: a retry of the attempt it already
\* accepted, another page than the pinned one, or the parent is closed.  No
\* second link (rule R3).
RecvConnectDuplicate(e) ==
    /\ Runs("parent")
    /\ hs[e] # <<>>
    /\ \/ st["parent"] = "closed"
       \/ Head(hs[e]) = accepted
       \/ ~PinAllows(Head(hs[e]))
    /\ hs' = [hs EXCEPT ![e] = Tail(@)]
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   sends, accepted, pinned, open, nextLink, hsBack, held, chan,
                   nextUid, aborts, answers, runs, loud>>

ResultIsMine(res) == res.cid = ConnectId(epoch, attempt)
ResultAccepts(res) == st["child"] \in {"connecting", "reconnecting"} /\ ResultIsMine(res)
\* Any result while connected: a parent accepted a $/connect after the one this
\* session came from (another page of the child, or the same attempt again
\* by a new parent page).
ResultHeals(res) == ~MutantNoHeal /\ st["child"] = "connected"

\* inbound $/connect result (child), for its current attempt: connected.
RecvConnectResult ==
    /\ Runs("child")
    /\ hsBack # <<>>
    /\ ResultAccepts(Head(hsBack))
    /\ st' = [st EXCEPT !["child"] = "connected"]
    /\ link' = [link EXCEPT !["child"] = Head(hsBack).link]
    /\ held' = held \cup {Head(hsBack).link}
    /\ hsBack' = Tail(hsBack)
    \* Its first message on the link confirms the session to the parent (R20).
    /\ chan' = IF MutantNoReady THEN chan
               ELSE Post(chan, Head(hsBack).link, "parent",
                         Msg("ready", NoId, 0, Head(hsBack).link))
    /\ UNCHANGED <<envVars, calls, issued, handlers, seen, attempt, sends,
                   accepted, pinned, open, nextLink, hs, nextUid, aborts,
                   answers, runs, loud>>

\* inbound $/connect result (child) while connected: the parent (or a new
\* parent page) has accepted another $/connect and left this child's link.
\* The child ends its session and starts a new attempt (rule R7).
RecvConnectResultForeign ==
    /\ Runs("child")
    /\ hsBack # <<>>
    /\ ResultHeals(Head(hsBack))
    /\ EndSession("child", "lost")
    /\ NewAttempt
    /\ hsBack' = Tail(hsBack)
    /\ UNCHANGED <<envVars, issued, accepted, pinned, nextLink, hs, held, chan, nextUid,
                   answers, runs, loud>>

\* inbound $/connect result (child), anything else: ignored.
RecvConnectResultIgnored ==
    /\ Runs("child")
    /\ hsBack # <<>>
    /\ ~ResultAccepts(Head(hsBack))
    /\ ~ResultHeals(Head(hsBack))
    /\ hsBack' = Tail(hsBack)
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   sends, accepted, pinned, open, nextLink, hs, held, chan, nextUid,
                   aborts, answers, runs, loud>>

-----------------------------------------------------------------------------
(* Environment: not step() events, but what the world does to the peers *)

\* The child page reloads (or a frozen one, evicted, is loaded again).
\* pagehide posts $/bye on the current link; the new page starts with a new
\* epoch and a fresh peer.  Every port of the old page closes and whatever
\* was in flight to it is lost.
ChildReload ==
    /\ pageAlive
    /\ epoch < MaxEpoch
    /\ LET bye == IF st["child"] = "connected" /\ ~frozen["child"]
                  THEN Post(chan, link["child"], "parent",
                            Msg("bye", NoId, 0, link["child"]))
                  ELSE chan
       IN chan' = IF MutantSharedChannel THEN bye
                  ELSE [g \in Links |-> [bye[g] EXCEPT !["child"] = <<>>]]
    /\ epoch' = epoch + 1
    /\ frozen' = [frozen EXCEPT !["child"] = FALSE]
    /\ st' = [st EXCEPT !["child"] = "connecting"]
    /\ link' = [link EXCEPT !["child"] = 0]
    /\ calls' = [calls EXCEPT !["child"] = [k \in Slots("child") |-> NoCall]]
    /\ issued' = [issued EXCEPT !["child"] = 0]
    /\ handlers' = [handlers EXCEPT !["child"] = {}]
    /\ seen' = [seen EXCEPT !["child"] = {}]
    /\ attempt' = 1
    /\ sends' = 0
    /\ open' = {}
    /\ hsBack' = <<>>
    /\ held' = {}
    /\ quit' = FALSE
    /\ UNCHANGED <<pageAlive, pepoch, freezes, faults, lostOn, firstPage, accepted,
                   pinned, nextLink, hs, nextUid, aborts, answers, runs, loud>>

\* The child page vanishes for good without a word (crash, killed, window
\* closed without pagehide, evicted from the back/forward cache).
ChildGone ==
    /\ pageAlive
    /\ pageAlive' = FALSE
    /\ frozen' = [frozen EXCEPT !["child"] = FALSE]
    /\ st' = [st EXCEPT !["child"] = "closed"]
    /\ link' = [link EXCEPT !["child"] = 0]
    /\ calls' = [calls EXCEPT !["child"] = [k \in Slots("child") |-> NoCall]]
    /\ handlers' = [handlers EXCEPT !["child"] = {}]
    /\ seen' = [seen EXCEPT !["child"] = {}]
    /\ open' = {}
    /\ hsBack' = <<>>
    /\ held' = {}
    /\ chan' = [g \in Links |-> [chan[g] EXCEPT !["child"] = <<>>]]
    /\ UNCHANGED <<epoch, pepoch, freezes, faults, lostOn, firstPage, quit, issued, attempt,
                   sends, accepted, pinned, nextLink, hs, nextUid, aborts,
                   answers, runs, loud>>

\* The parent page reloads (or navigates and a new page is loaded in its
\* place, also after the back/forward cache evicted it).  pagehide posts a
\* final $/bye on its session (unless frozen: it said goodbye when it froze);
\* the new page starts with a new epoch and a fresh peer that attaches to
\* the same child window.  Every port of the old page closes; whatever was
\* in flight to it, on its links and on the handshake path, is lost.
ParentReload ==
    /\ pepoch < MaxParentEpoch
    /\ LET bye == IF link["parent"] # 0 /\ ~frozen["parent"]
                  THEN Post(chan, link["parent"], "child",
                            Msg("bye", NoId, 0, link["parent"]))
                  ELSE chan
       IN chan' = [g \in Links |-> [bye[g] EXCEPT !["parent"] = <<>>]]
    /\ pepoch' = pepoch + 1
    /\ frozen' = [frozen EXCEPT !["parent"] = FALSE]
    /\ st' = [st EXCEPT !["parent"] = "connecting"]
    /\ link' = [link EXCEPT !["parent"] = 0]
    /\ calls' = [calls EXCEPT !["parent"] = [k \in Slots("parent") |-> NoCall]]
    /\ issued' = [issued EXCEPT !["parent"] = 0]
    /\ handlers' = [handlers EXCEPT !["parent"] = {}]
    /\ seen' = [seen EXCEPT !["parent"] = {}]
    /\ accepted' = NoId
    /\ pinned' = 0
    /\ firstPage' = 0
    /\ open' = {}
    /\ hs' = [e \in Epochs |-> <<>>]
    /\ loud' = [loud EXCEPT !["parent"] = FALSE]
    /\ UNCHANGED <<epoch, pageAlive, freezes, faults, lostOn, quit, attempt, sends, nextLink,
                   hsBack, held, nextUid, aborts, answers, runs>>

\* A posted $/connect is lost because the parent is not listening: not yet
\* (an iframe that loaded before attach() was called), or its page is
\* frozen.
ConnectLost(e) ==
    /\ st["parent"] = "connecting" \/ frozen["parent"]
    /\ hs[e] # <<>>
    /\ hs' = [hs EXCEPT ![e] = Tail(@)]
    /\ UNCHANGED <<envVars, st, link, calls, issued, handlers, seen, attempt,
                   sends, accepted, pinned, open, nextLink, hsBack, held, chan,
                   nextUid, aborts, answers, runs, loud>>

\* Fault: a session message is lost.
LoseMessage(g, r) ==
    /\ faults < MaxFaults
    /\ HasMsg(r, g)
    /\ chan' = Pop(chan, g, r)
    /\ faults' = faults + 1
    /\ lostOn' = lostOn \cup {<<g, Head(chan[g][r]).t>>}
    /\ UNCHANGED <<epoch, pageAlive, pepoch, frozen, freezes, firstPage, quit, st, link,
                   calls, issued, handlers, seen, attempt, sends, accepted,
                   pinned, open, nextLink, hs, hsBack, held, nextUid, aborts, answers,
                   runs, loud>>

\* Fault: a request, response or $/cancel is delivered twice (a misbehaving
\* transport or a custom peer).
DuplicateMessage(g, r) ==
    /\ faults < MaxFaults
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t \in {"req", "res", "cancel"}
    /\ chan' = [chan EXCEPT ![g][r] = <<Head(@)>> \o @]
    /\ faults' = faults + 1
    /\ UNCHANGED <<epoch, pageAlive, pepoch, frozen, freezes, firstPage, quit, lostOn, st, link,
                   calls, issued, handlers, seen, attempt, sends, accepted,
                   pinned, open, nextLink, hs, hsBack, held, nextUid, aborts, answers,
                   runs, loud>>

\* Fault: a $/connect result is lost on its way to the child (a dropped
\* BroadcastChannel message, a custom transport that throws or drops).
\* Unlike LoseMessage it excuses nothing: the handshake must converge.
LoseResult ==
    /\ faults < MaxFaults
    /\ hsBack # <<>>
    /\ hsBack' = Tail(hsBack)
    /\ faults' = faults + 1
    /\ UNCHANGED <<epoch, pageAlive, pepoch, frozen, freezes, firstPage, quit, lostOn,
                   st, link, calls, issued, handlers, seen, attempt, sends, accepted,
                   pinned, open, nextLink, hs, held, chan, nextUid, aborts, answers,
                   runs, loud>>

-----------------------------------------------------------------------------
Deliver(r) ==
    \E g \in Links :
        \/ RecvRequest(r, g)
        \/ RecvRequestRepeated(r, g)
        \/ RecvResponse(r, g)
        \/ RecvCancel(r, g)
        \/ RecvBye(r, g)
        \/ RecvStale(r, g)
        \/ r = "parent" /\ RecvReady(g)

Handshake ==
    \/ \E e \in Epochs : RecvConnect(e) \/ RecvConnectDuplicate(e)
    \/ RecvConnectResult
    \/ RecvConnectResultForeign
    \/ RecvConnectResultIgnored

Next ==
    \/ \E r \in Roles :
        \/ Call(r)
        \/ CallWhileDisconnected(r)
        \/ \E k \in Slots(r) : CallTimeout(r, k) \/ CallAbort(r, k)
        \/ HandlerSettles(r)
        \/ Deliver(r)
        \/ Dispose(r)
        \/ TransportClosed(r)
        \/ HeartbeatTimeout(r)
        \/ Suspend(r)
        \/ Resume(r)
    \/ Handshake
    \/ ConnectRetry
    \/ ChildHandshakeTimeout
    \/ ParentHandshakeTimeout
    \/ ChildReload
    \/ ChildGone
    \/ ParentReload
    \/ \E e \in Epochs : ConnectLost(e)
    \/ \E g \in Links, r \in Roles : LoseMessage(g, r) \/ DuplicateMessage(g, r)
    \/ LoseResult

(***************************************************************************)
(* Fairness: what the protocol may rely on.  Messages in flight are        *)
(* eventually delivered, timers eventually fire.  Nothing is assumed of    *)
(* the user (calls, aborts, dispose), of the pages (reload, vanish,        *)
(* freeze, restore), of handlers (they may never settle) or of faults.  A  *)
(* frozen page runs nothing, so none of its actions is enabled.  A dead    *)
(* link is noticed only when the heartbeat is on: browsers do not reliably *)
(* report a MessagePort closing, and a BroadcastChannel never does.  A     *)
(* heartbeat timeout is certain only when the peer is away; a spurious one *)
(* (slow answer) may happen but is never assumed.                          *)
(***************************************************************************)
Fairness ==
    /\ \A r \in Roles : WF_vars(Deliver(r))
    /\ WF_vars(Handshake)
    /\ WF_vars(ConnectRetry)
    /\ WF_vars(ChildHandshakeTimeout)
    /\ WF_vars(ParentHandshakeTimeout)
    /\ \A r \in Roles : WF_vars(\E k \in Slots(r) : CallTimeout(r, k))
    /\ \A r \in Heartbeat :
           WF_vars(TransportClosed(r) \/ (PeerAway(r) /\ HeartbeatTimeout(r)))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties.  README.md states each in plain words with its harm. *)

TypeOK ==
    /\ epoch \in Epochs
    /\ pageAlive \in BOOLEAN
    /\ pepoch \in 1..MaxParentEpoch
    /\ frozen \in [Roles -> BOOLEAN]
    /\ freezes \in 0..MaxFreezes
    /\ st \in [Roles -> PeerStates]
    /\ link \in [Roles -> 0..MaxLinks]
    /\ \A r \in Roles : \A k \in Slots(r) :
           /\ calls[r][k].st \in {"idle", "pending", "settled"}
           /\ calls[r][k].how \in Outcomes
    /\ attempt \in 1..MaxAttempts
    /\ sends \in 0..MaxSends
    /\ pinned \in 0..MaxEpoch
    /\ open \subseteq Links
    /\ nextLink \in 1..(MaxLinks + 1)
    /\ nextUid \in 1..(MaxUid + 1)
    /\ faults \in 0..MaxFaults
    /\ quit \in BOOLEAN
    /\ lostOn \subseteq Links \X {"req", "res", "cancel", "bye", "byeS", "ready"}

\* Every call settles at most once, and a settled call has settled exactly once.
SettleOnce ==
    \A r \in Roles : \A k \in Slots(r) :
        /\ calls[r][k].n <= 1
        /\ (calls[r][k].st = "settled") <=> (calls[r][k].n = 1)

\* A call that settled with a response settled with the answer to its own
\* request, never with the answer to another call of another session or page.
NoStaleDelivery ==
    \A r \in Roles : \A k \in Slots(r) :
        calls[r][k].how = "ok" => calls[r][k].resp = calls[r][k].uid

\* The caller gave up on call u (it timed out or was aborted).
GaveUp(u) ==
    \E r \in Roles : \E k \in Slots(r) :
        /\ calls[r][k].uid = u
        /\ calls[r][k].st = "settled"
        /\ calls[r][k].how \in {"timeout", "abort"}

\* A handler for call u runs and its signal has not been aborted.
Unaborted(u) == \E r \in Roles : \E h \in handlers[r] : h.uid = u /\ ~h.aborted

\* The handler for call u runs on a page that is frozen.
CalleeFrozen(u) == \E r \in Roles : frozen[r] /\ \E h \in handlers[r] : h.uid = u

\* A $/cancel was lost on the session of the handler for call u.
CancelLost(u) ==
    \E r \in Roles : \E h \in handlers[r] : h.uid = u /\ <<h.sess, "cancel">> \in lostOn

\* Once the caller gives up on a call, the callee's handler for it is
\* eventually aborted (or ends), unless its page goes away or into the
\* back/forward cache, or the $/cancel for it is lost (rule R17).  The
\* caller's own page freezing excuses nothing: it ends its session with a
\* suspended $/bye, which aborts the handler.
GiveUpReachesHandler ==
    \A u \in Uids :
        (GaveUp(u) /\ Unaborted(u))
            ~> (~Unaborted(u) \/ ~pageAlive \/ CalleeFrozen(u) \/ CancelLost(u))

\* Every call that is pending eventually settles (or its page is gone).
EventualSettle ==
    \A r \in Roles : \A k \in Slots(r) :
        calls[r][k].st = "pending" ~> calls[r][k].st # "pending"

\* A closed peer has no pending call, no running handler, no transport, no
\* armed timer, and has sent nothing since it closed.
ClosedIsQuiet ==
    \A r \in Roles : st[r] = "closed" =>
        /\ \A k \in Slots(r) : calls[r][k].st # "pending"
        /\ handlers[r] = {}
        /\ link[r] = 0
        /\ ~loud[r]

\* Every running handler and every pending call belongs to the peer's
\* current session.
SessionIsolation ==
    \A r \in Roles :
        /\ \A h \in handlers[r] : h.sess = link[r]
        /\ \A k \in Slots(r) : calls[r][k].st = "pending" => calls[r][k].sess = link[r]

\* The parent never holds two live transports for its one child.
SingleTransport == open \subseteq {link["parent"]}

Converged ==
    /\ st["parent"] = "connected"
    /\ st["child"] = "connected"
    /\ link["parent"] = link["child"]

\* A session message of type in ts was lost on a current link of either
\* side, and the heartbeat, which is sure to notice, is not on both sides.
LostOnSession(ts) ==
    /\ \E p \in lostOn : p[1] \in {link["parent"], link["child"]} /\ p[2] \in ts
    /\ Heartbeat # Roles
AnyType == {"req", "res", "cancel", "bye", "byeS", "ready"}

\* Eventually, for good, both sides are connected on the same link, or the
\* side that is not connected is not left behind: the parent has closed and
\* the child is not connected, or the child has closed (not of its own
\* accord while reconnecting) and the parent is not connected; or the child
\* page is gone, or a page stays in the back/forward cache (a page frozen
\* for good is as gone as a vanished one).  A side left connected across
\* from a closed one is excused only by a lost session message, and a
\* session the parent never confirmed only by a lost $/ready (R20), both
\* only without the heartbeat on both sides.
HandshakeConverges ==
    <>[](\/ Converged
         \/ LostOnSession({"ready"})
         \/ st["parent"] = "closed" /\ (st["child"] # "connected" \/ LostOnSession(AnyType))
         \/ st["child"] = "closed" /\ ~quit
            /\ (st["parent"] # "connected" \/ LostOnSession(AnyType))
         \/ ~pageAlive
         \/ frozen["parent"]
         \/ frozen["child"])

\* A handler's signal is aborted at most once, and an aborted call is never
\* settled again by its late response.
CancelIsSafe ==
    /\ \A u \in Uids : aborts[u] <= 1
    /\ \A r \in Roles : \A k \in Slots(r) :
           calls[r][k].how = "abort" => calls[r][k].n = 1

\* The callee sends at most one response per request.
AnswerOnce == \A u \in Uids : answers[u] <= 1

\* The callee runs at most one handler per request, also when the request
\* is delivered twice.
RunOnce == \A u \in Uids : runs[u] <= 1

\* A page in the back/forward cache holds no session: no pending call, no
\* running handler, no transport.
SuspendIsQuiet ==
    \A r \in Roles : frozen[r] =>
        /\ st[r] # "connected"
        /\ link[r] = 0
        /\ handlers[r] = {}
        /\ \A k \in Slots(r) : calls[r][k].st # "pending"

\* A pinned parent only ever serves the first child page it accepted.
PinnedToFirstPage ==
    PinChild => (accepted = NoId \/ accepted[1] = firstPage)

\* One transport can carry both the handshake and the session (iwpc.connect):
\* the child then routes a response by its id alone, so no call of the
\* current child page may carry the id of one of that page's $/connect
\* attempts (rule R16).
ChildConnectIds == {ConnectId(epoch, a) : a \in 1..MaxAttempts}
IdSpaces ==
    \A k \in Slots("child") :
        calls["child"][k].st # "idle" => calls["child"][k].id \notin ChildConnectIds

=============================================================================
