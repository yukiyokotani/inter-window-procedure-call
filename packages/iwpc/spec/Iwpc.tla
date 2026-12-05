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
(*  - The parent page never reloads.  The child page reloads (new epoch)   *)
(*    up to MaxEpoch - 1 times and can vanish for good.                    *)
(*  - A "link" is one session transport: one MessageChannel, or one        *)
(*    per-epoch BroadcastChannel (rule R1 in README.md).  Each accepted    *)
(*    $/connect creates a fresh link.  Messages on a link are FIFO per     *)
(*    direction.                                                           *)
(*  - The handshake path (window.postMessage, or the broadcast handshake   *)
(*    channel) is FIFO per child page but unordered across child pages:    *)
(*    a $/connect from an old page may arrive after one from a new page.   *)
(*    A result posted by the parent reaches the child page that is alive   *)
(*    when it is posted, whichever epoch it answers.                       *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
    MaxEpoch,      \* child page loads in one behaviour (1 = the child never reloads)
    MaxAttempts,   \* $/connect attempts one child page may start
    MaxSends,      \* times one attempt is posted (first post + retries)
    ParentCalls,   \* calls the parent makes in one behaviour
    ChildCalls,    \* calls each child page makes
    MaxFaults,     \* session messages lost or duplicated in one behaviour
    Heartbeat,     \* TRUE: $/ping heartbeat on, so a dead link or peer is eventually noticed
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
    MutantCancelReplies     \* $/cancel is answered at once and again when the handler settles

ASSUME
    /\ MaxEpoch \in Nat \ {0}
    /\ MaxAttempts \in Nat \ {0}
    /\ MaxSends \in Nat \ {0}
    /\ ParentCalls \in Nat
    /\ ChildCalls \in Nat
    /\ MaxFaults \in Nat
    /\ Heartbeat \in BOOLEAN

Roles == {"parent", "child"}
Other(r) == IF r = "parent" THEN "child" ELSE "parent"

Epochs == 1..MaxEpoch
\* Every accepted $/connect consumes one posted $/connect, so this bounds links.
MaxLinks == MaxEpoch * MaxAttempts * MaxSends
Links == 1..MaxLinks
\* Ghost identity of every call ever issued, never reused (not a wire id).
MaxUid == ParentCalls + MaxEpoch * ChildCalls
Uids == 1..MaxUid

NumSlots(r) == IF r = "parent" THEN ParentCalls ELSE ChildCalls
Slots(r) == 1..NumSlots(r)

PeerStates == {"connecting", "connected", "reconnecting", "closed"}
Outcomes == {"none", "ok", "timeout", "abort", "lost", "disposed"}

NoId == <<0, 0>>
NoCall == [st |-> "idle", id |-> NoId, uid |-> 0, sess |-> 0,
           how |-> "none", resp |-> 0, n |-> 0]

VARIABLES
    \* --- environment: the child page ---
    epoch,      \* epoch of the live child page load
    pageAlive,  \* FALSE once the child window is gone for good
    \* --- peer state, one per role (what step() keeps in PeerState) ---
    st,         \* [Roles -> PeerStates]
    link,       \* [Roles -> 0..MaxLinks]  current session link; 0 = none
    calls,      \* [r -> [Slots(r) -> call record]]  outbound calls
    issued,     \* [Roles -> Nat]  call counter (wire id counter) of this page
    handlers,   \* [Roles -> SUBSET handler record]  inbound requests being handled
    attempt,    \* child: current $/connect attempt of this page
    sends,      \* child: times the current attempt has been posted
    accepted,   \* parent: the <<epoch, attempt>> of the $/connect it last accepted
    \* --- network ---
    open,       \* links whose two ends are both still open
    nextLink,   \* id of the next link the parent creates
    hs,         \* [Epochs -> Seq(<<epoch, attempt>>)]  $/connect in flight, per sending page
    hsBack,     \* Seq([cid, link])  $/connect results in flight to the live child page
    chan,       \* [Links -> [Roles -> Seq(message)]]  chan[g][r]: in flight to r on link g
    \* --- ghosts (for properties only; no code holds them) ---
    nextUid,    \* next call uid
    aborts,     \* [Uids -> Nat]  times the handler of that call had its signal aborted
    answers,    \* [Uids -> Nat]  responses the callee sent for that call
    loud,       \* [Roles -> BOOLEAN]  the peer sent something while closed
    faults      \* session messages lost or duplicated so far

vars == <<epoch, pageAlive, st, link, calls, issued, handlers, attempt, sends,
          accepted, open, nextLink, hs, hsBack, chan, nextUid, aborts,
          answers, loud, faults>>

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

\* Wire id of r's n-th call: "<epoch>:<n>".  The parent page never reloads,
\* so its epoch is one constant, written 0.
IdOf(r, n) ==
    IF r = "parent" THEN <<0, n>>
    ELSE <<IF MutantNoEpochInIds THEN 0 ELSE epoch, n>>

Loud(r) == [loud EXCEPT ![r] = @ \/ st[r] = "closed"]

\* step() acts on a session message only from the peer's current transport,
\* and only while connected.
Readable(r, g) == MutantSharedChannel \/ g = link[r]

\* The other side is not on r's link: no $/ping answer will ever come.
PeerAway(r) == ~(st[Other(r)] = "connected" /\ link[Other(r)] = link[r])
Acceptable(r, g) == Readable(r, g) /\ st[r] = "connected"

HasMsg(r, g) == chan[g][r] # <<>>

\* The session of r ends: pending calls rejected with `how`, in-flight
\* handlers aborted and forgotten, the link closed.  Leaves st to the caller.
EndSession(r, how) ==
    /\ calls' = [calls EXCEPT ![r] = RejectAll(r, how)]
    /\ aborts' = AbortAll(r)
    /\ handlers' = [handlers EXCEPT ![r] = {}]
    /\ open' = open \ {link[r]}
    /\ link' = [link EXCEPT ![r] = 0]

\* The child starts a fresh $/connect attempt, or gives up when the model's
\* attempt budget is spent (a bound, not a protocol rule).
NewAttempt ==
    IF attempt < MaxAttempts
    THEN /\ st' = [st EXCEPT !["child"] = "reconnecting"]
         /\ attempt' = attempt + 1
         /\ sends' = 0
    ELSE /\ st' = [st EXCEPT !["child"] = "closed"]
         /\ UNCHANGED <<attempt, sends>>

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
    /\ st = [r \in Roles |-> "connecting"]
    /\ link = [r \in Roles |-> 0]
    /\ calls = [r \in Roles |-> [k \in Slots(r) |-> NoCall]]
    /\ issued = [r \in Roles |-> 0]
    /\ handlers = [r \in Roles |-> {}]
    /\ attempt = 1
    /\ sends = 0
    /\ accepted = NoId
    /\ open = {}
    /\ nextLink = 1
    /\ hs = [e \in Epochs |-> <<>>]
    /\ hsBack = <<>>
    /\ chan = [g \in Links |-> [r \in Roles |-> <<>>]]
    /\ nextUid = 1
    /\ aborts = [u \in Uids |-> 0]
    /\ answers = [u \in Uids |-> 0]
    /\ loud = [r \in Roles |-> FALSE]
    /\ faults = 0

-----------------------------------------------------------------------------
(* step() events: caller side *)

\* call: the user calls a procedure while connected.  Sends the request.
Call(r) ==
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
    /\ UNCHANGED <<epoch, pageAlive, st, link, handlers, attempt, sends, accepted,
                   open, nextLink, hs, hsBack, aborts, answers, faults>>

\* call while not connected: rejected at once with IwpcConnectionLostError
\* (rule R5).  Nothing is sent and nothing stays pending.
CallWhileDisconnected(r) ==
    /\ st[r] # "connected"
    /\ UNCHANGED vars

\* callTimeout: the call's timer fires.
CallTimeout(r, k) ==
    /\ ~MutantNoTimeout
    /\ calls[r][k].st = "pending"
    /\ calls' = [calls EXCEPT ![r][k] = Settled(@, "timeout", 0)]
    /\ UNCHANGED <<epoch, pageAlive, st, link, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

\* abort: the call's AbortSignal fires.  Rejects locally, sends $/cancel.
CallAbort(r, k) ==
    /\ calls[r][k].st = "pending"
    /\ calls' = [calls EXCEPT ![r][k] = Settled(@, "abort", 0)]
    /\ chan' = Post(chan, link[r], Other(r), Msg("cancel", calls[r][k].id, 0, link[r]))
    /\ loud' = Loud(r)
    /\ UNCHANGED <<epoch, pageAlive, st, link, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, nextUid, aborts, answers,
                   faults>>

\* inbound response (success or error): settles the pending call with that id;
\* an unknown, late or duplicate id is ignored.
RecvResponse(r, g) ==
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
    /\ UNCHANGED <<epoch, pageAlive, st, link, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, nextUid, aborts, answers,
                   loud, faults>>

-----------------------------------------------------------------------------
(* step() events: callee side *)

\* inbound request: start the handler.
RecvRequest(r, g) ==
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "req"
    /\ Acceptable(r, g)
    /\ LET m == Head(chan[g][r])
       IN handlers' = [handlers EXCEPT ![r] = @ \cup
                         {[id |-> m.id, uid |-> m.uid, sess |-> m.sess, aborted |-> FALSE]}]
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, nextUid, aborts, answers,
                   loud, faults>>

\* handlerSettled: the handler returned or threw.  Exactly one response is
\* sent per request, also when it was cancelled (rule R6).
HandlerSettles(r) ==
    /\ \E h \in handlers[r] :
        /\ handlers' = [handlers EXCEPT ![r] = @ \ {h}]
        /\ chan' = Post(chan, link[r], Other(r), Msg("res", h.id, h.uid, link[r]))
        /\ answers' = [answers EXCEPT ![h.uid] = @ + 1]
    /\ loud' = Loud(r)
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, nextUid, aborts, faults>>

\* inbound $/cancel: abort the signal of the running handler with that id,
\* once.  Unknown or finished ids are a no-op.
RecvCancel(r, g) ==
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
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, nextUid, faults>>

-----------------------------------------------------------------------------
(* step() events: session end *)

\* inbound $/bye on the current link.  The parent waits for the child to come
\* back (it may be reloading); the child closes (the parent is gone for good).
RecvBye(r, g) ==
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t = "bye"
    /\ Acceptable(r, g)
    /\ EndSession(r, "lost")
    /\ st' = [st EXCEPT ![r] = IF r = "parent" THEN "reconnecting" ELSE "closed"]
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<epoch, pageAlive, issued, attempt, sends, accepted, nextLink,
                   hs, hsBack, nextUid, answers, loud, faults>>

\* any session message on a transport that is not current, or while not
\* connected: dropped (rule R2).
RecvStale(r, g) ==
    /\ HasMsg(r, g)
    /\ ~Acceptable(r, g)
    /\ chan' = Pop(chan, g, r)
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hs, hsBack, nextUid, aborts,
                   answers, loud, faults>>

\* dispose: the user disposes the peer (or the page hides).  Sends $/bye,
\* rejects every call with IwpcDisposedError, aborts every handler.
Dispose(r) ==
    /\ st[r] # "closed"
    /\ r = "child" => pageAlive
    /\ LET bye == IF st[r] = "connected"
                  THEN Post(chan, link[r], Other(r), Msg("bye", NoId, 0, link[r]))
                  ELSE chan
       IN chan' = bye
    /\ IF MutantDisposeKeepsWork
       THEN UNCHANGED <<calls, handlers, aborts>>
       ELSE /\ calls' = [calls EXCEPT ![r] = RejectAll(r, "disposed")]
            /\ aborts' = AbortAll(r)
            /\ handlers' = [handlers EXCEPT ![r] = {}]
    /\ open' = open \ {link[r]}
    /\ link' = [link EXCEPT ![r] = 0]
    /\ st' = [st EXCEPT ![r] = "closed"]
    /\ UNCHANGED <<epoch, pageAlive, issued, attempt, sends, accepted, nextLink,
                   hs, hsBack, nextUid, answers, loud, faults>>

\* transportClose: the transport reports it closed (the other end closed it or
\* its page is gone).  Not every browser reports this; see Heartbeat.
TransportClosed(r) ==
    /\ ~MutantSharedChannel
    /\ st[r] = "connected"
    /\ link[r] \notin open
    /\ LoseSession(r)
    /\ UNCHANGED <<epoch, pageAlive, issued, accepted, nextLink, hs, hsBack, chan,
                   nextUid, answers, loud, faults>>

\* heartbeatTimeout: no valid $/ping answer in time.  Its timer runs for the
\* whole session, so it can fire whenever r is connected: spuriously, while
\* an answer is merely slow, and for certain (Fairness) when the other side is
\* not on this link.
HeartbeatTimeout(r) ==
    /\ Heartbeat
    /\ st[r] = "connected"
    /\ LoseSession(r)
    /\ UNCHANGED <<epoch, pageAlive, issued, accepted, nextLink, hs, hsBack, chan,
                   nextUid, answers, loud, faults>>

-----------------------------------------------------------------------------
(* step() events: handshake *)

\* connectTimer (child): post $/connect for the current attempt; first post
\* and every retry until the handshake timeout (rule R3).
ConnectRetry ==
    /\ pageAlive
    /\ st["child"] \in {"connecting", "reconnecting"}
    /\ sends < MaxSends
    /\ hs' = [hs EXCEPT ![epoch] = Append(@, <<epoch, attempt>>)]
    /\ sends' = sends + 1
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   accepted, open, nextLink, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

\* handshakeTimeout (child): no matching result in time; fails with
\* IwpcHandshakeError.
ChildHandshakeTimeout ==
    /\ pageAlive
    /\ st["child"] \in {"connecting", "reconnecting"}
    /\ st' = [st EXCEPT !["child"] = "closed"]
    /\ UNCHANGED <<epoch, pageAlive, link, calls, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

\* handshakeTimeout (parent): open()/attach() saw no $/connect in time
\* (rule R4).
ParentHandshakeTimeout ==
    /\ st["parent"] = "connecting"
    /\ st' = [st EXCEPT !["parent"] = "closed"]
    /\ UNCHANGED <<epoch, pageAlive, link, calls, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

\* inbound $/connect (parent), accepted: any id other than the one last
\* accepted.  Ends the current session, opens a new link, replies with it.
RecvConnect(e) ==
    /\ hs[e] # <<>>
    /\ st["parent"] # "closed"
    /\ Head(hs[e]) # accepted
    /\ LET cid == Head(hs[e])
           g == nextLink
       IN /\ hs' = [hs EXCEPT ![e] = Tail(@)]
          /\ calls' = [calls EXCEPT !["parent"] = RejectAll("parent", "lost")]
          /\ aborts' = AbortAll("parent")
          /\ handlers' = [handlers EXCEPT !["parent"] = {}]
          /\ open' = (IF MutantKeepOldLink THEN open ELSE open \ {link["parent"]})
                     \cup (IF pageAlive THEN {g} ELSE {})
          /\ link' = [link EXCEPT !["parent"] = g]
          /\ st' = [st EXCEPT !["parent"] = "connected"]
          /\ accepted' = cid
          /\ nextLink' = nextLink + 1
          /\ hsBack' = IF pageAlive THEN Append(hsBack, [cid |-> cid, link |-> g])
                       ELSE hsBack
    /\ UNCHANGED <<epoch, pageAlive, issued, attempt, sends, chan, nextUid,
                   answers, loud, faults>>

\* inbound $/connect (parent), ignored: a retry of the attempt it already
\* accepted, or the parent is closed.  No second link (rule R3).
RecvConnectDuplicate(e) ==
    /\ hs[e] # <<>>
    /\ \/ st["parent"] = "closed"
       \/ Head(hs[e]) = accepted
    /\ hs' = [hs EXCEPT ![e] = Tail(@)]
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

ResultIsMine(res) == res.cid = <<epoch, attempt>>
ResultAccepts(res) == st["child"] \in {"connecting", "reconnecting"} /\ ResultIsMine(res)
ResultHeals(res) == ~MutantNoHeal /\ st["child"] = "connected" /\ ~ResultIsMine(res)

\* inbound $/connect result (child), for its current attempt: connected.
RecvConnectResult ==
    /\ hsBack # <<>>
    /\ ResultAccepts(Head(hsBack))
    /\ st' = [st EXCEPT !["child"] = "connected"]
    /\ link' = [link EXCEPT !["child"] = Head(hsBack).link]
    /\ hsBack' = Tail(hsBack)
    /\ UNCHANGED <<epoch, pageAlive, calls, issued, handlers, attempt, sends,
                   accepted, open, nextLink, hs, chan, nextUid, aborts, answers,
                   loud, faults>>

\* inbound $/connect result (child), not for its attempt, while connected:
\* the parent has accepted another $/connect and left this child's link.
\* The child ends its session and starts a new attempt (rule R7).
RecvConnectResultForeign ==
    /\ hsBack # <<>>
    /\ ResultHeals(Head(hsBack))
    /\ EndSession("child", "lost")
    /\ NewAttempt
    /\ hsBack' = Tail(hsBack)
    /\ UNCHANGED <<epoch, pageAlive, issued, accepted, nextLink, hs, chan, nextUid,
                   answers, loud, faults>>

\* inbound $/connect result (child), anything else: ignored.
RecvConnectResultIgnored ==
    /\ hsBack # <<>>
    /\ ~ResultAccepts(Head(hsBack))
    /\ ~ResultHeals(Head(hsBack))
    /\ hsBack' = Tail(hsBack)
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hs, chan, nextUid, aborts,
                   answers, loud, faults>>

-----------------------------------------------------------------------------
(* Environment: not step() events, but what the world does to the peers *)

\* The child page reloads.  pagehide posts $/bye on the current link; the new
\* page starts with a new epoch and a fresh peer.  Every port of the old page
\* closes and whatever was in flight to it is lost.
ChildReload ==
    /\ pageAlive
    /\ epoch < MaxEpoch
    /\ LET bye == IF st["child"] = "connected"
                  THEN Post(chan, link["child"], "parent",
                            Msg("bye", NoId, 0, link["child"]))
                  ELSE chan
       IN chan' = IF MutantSharedChannel THEN bye
                  ELSE [g \in Links |-> [bye[g] EXCEPT !["child"] = <<>>]]
    /\ epoch' = epoch + 1
    /\ st' = [st EXCEPT !["child"] = "connecting"]
    /\ link' = [link EXCEPT !["child"] = 0]
    /\ calls' = [calls EXCEPT !["child"] = [k \in Slots("child") |-> NoCall]]
    /\ issued' = [issued EXCEPT !["child"] = 0]
    /\ handlers' = [handlers EXCEPT !["child"] = {}]
    /\ attempt' = 1
    /\ sends' = 0
    /\ open' = {}
    /\ hsBack' = <<>>
    /\ UNCHANGED <<pageAlive, accepted, nextLink, hs, nextUid, aborts, answers,
                   loud, faults>>

\* The child page vanishes for good without a word (crash, killed, window
\* closed without pagehide).
ChildGone ==
    /\ pageAlive
    /\ pageAlive' = FALSE
    /\ st' = [st EXCEPT !["child"] = "closed"]
    /\ link' = [link EXCEPT !["child"] = 0]
    /\ calls' = [calls EXCEPT !["child"] = [k \in Slots("child") |-> NoCall]]
    /\ handlers' = [handlers EXCEPT !["child"] = {}]
    /\ open' = {}
    /\ hsBack' = <<>>
    /\ chan' = [g \in Links |-> [chan[g] EXCEPT !["child"] = <<>>]]
    /\ UNCHANGED <<epoch, issued, attempt, sends, accepted, nextLink, hs, nextUid,
                   aborts, answers, loud, faults>>

\* A posted $/connect is lost because the parent is not listening yet (an
\* iframe that loaded before attach() was called).
ConnectLost(e) ==
    /\ st["parent"] = "connecting"
    /\ hs[e] # <<>>
    /\ hs' = [hs EXCEPT ![e] = Tail(@)]
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hsBack, chan, nextUid, aborts,
                   answers, loud, faults>>

\* Fault: a session message is lost.
LoseMessage(g, r) ==
    /\ faults < MaxFaults
    /\ HasMsg(r, g)
    /\ chan' = Pop(chan, g, r)
    /\ faults' = faults + 1
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hs, hsBack, nextUid, aborts,
                   answers, loud>>

\* Fault: a response or $/cancel is delivered twice (a misbehaving transport
\* or a custom peer).
DuplicateMessage(g, r) ==
    /\ faults < MaxFaults
    /\ HasMsg(r, g)
    /\ Head(chan[g][r]).t \in {"res", "cancel"}
    /\ chan' = [chan EXCEPT ![g][r] = <<Head(@)>> \o @]
    /\ faults' = faults + 1
    /\ UNCHANGED <<epoch, pageAlive, st, link, calls, issued, handlers, attempt,
                   sends, accepted, open, nextLink, hs, hsBack, nextUid, aborts,
                   answers, loud>>

-----------------------------------------------------------------------------
Deliver(r) ==
    \E g \in Links :
        \/ RecvRequest(r, g)
        \/ RecvResponse(r, g)
        \/ RecvCancel(r, g)
        \/ RecvBye(r, g)
        \/ RecvStale(r, g)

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
    \/ Handshake
    \/ ConnectRetry
    \/ ChildHandshakeTimeout
    \/ ParentHandshakeTimeout
    \/ ChildReload
    \/ ChildGone
    \/ \E e \in Epochs : ConnectLost(e)
    \/ \E g \in Links, r \in Roles : LoseMessage(g, r) \/ DuplicateMessage(g, r)

(***************************************************************************)
(* Fairness: what the protocol may rely on.  Messages in flight are        *)
(* eventually delivered, timers eventually fire.  Nothing is assumed of    *)
(* the user (calls, aborts, dispose), of the page (reload, vanish), of     *)
(* handlers (they may never settle) or of faults.  A dead link is noticed  *)
(* only when the heartbeat is on: browsers do not reliably report a        *)
(* MessagePort closing, and a BroadcastChannel never does.  A heartbeat    *)
(* timeout is certain only when the peer is away; a spurious one (slow     *)
(* answer) may happen but is never assumed.                                *)
(***************************************************************************)
Fairness ==
    /\ \A r \in Roles : WF_vars(Deliver(r))
    /\ WF_vars(Handshake)
    /\ WF_vars(ConnectRetry)
    /\ WF_vars(ChildHandshakeTimeout)
    /\ WF_vars(ParentHandshakeTimeout)
    /\ \A r \in Roles : WF_vars(\E k \in Slots(r) : CallTimeout(r, k))
    /\ \A r \in {x \in Roles : Heartbeat} :
           WF_vars(TransportClosed(r) \/ (PeerAway(r) /\ HeartbeatTimeout(r)))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties.  README.md states each in plain words with its harm. *)

TypeOK ==
    /\ epoch \in Epochs
    /\ pageAlive \in BOOLEAN
    /\ st \in [Roles -> PeerStates]
    /\ link \in [Roles -> 0..MaxLinks]
    /\ \A r \in Roles : \A k \in Slots(r) :
           /\ calls[r][k].st \in {"idle", "pending", "settled"}
           /\ calls[r][k].how \in Outcomes
    /\ attempt \in 1..MaxAttempts
    /\ sends \in 0..MaxSends
    /\ open \subseteq Links
    /\ nextLink \in 1..(MaxLinks + 1)
    /\ nextUid \in 1..(MaxUid + 1)
    /\ faults \in 0..MaxFaults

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

\* Eventually, for good, both sides are connected on the same link, or one
\* side has closed, or the child page is gone.
HandshakeConverges ==
    <>[](Converged \/ st["parent"] = "closed" \/ st["child"] = "closed" \/ ~pageAlive)

\* A handler's signal is aborted at most once, and an aborted call is never
\* settled again by its late response.
CancelIsSafe ==
    /\ \A u \in Uids : aborts[u] <= 1
    /\ \A r \in Roles : \A k \in Slots(r) :
           calls[r][k].how = "abort" => calls[r][k].n = 1

\* The callee sends at most one response per request.
AnswerOnce == \A u \in Uids : answers[u] <= 1

=============================================================================
