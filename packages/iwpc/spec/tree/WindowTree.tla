---------------------------- MODULE WindowTree ----------------------------
(***************************************************************************)
(* The window tree of iwpc (#73): bound lifetimes, the cascade when a      *)
(* window ends for good, the two-phase close request with refusal, forced  *)
(* close, windows that vanish without a word, and a parent's reload under  *)
(* both reload policies.                                                   *)
(*                                                                         *)
(* A companion to Iwpc.tla, not an extension of it. Each parent-child edge *)
(* here is one iwpc session, abstracted to what Iwpc.tla proves about it:  *)
(*                                                                         *)
(*   E1. Messages on a session arrive in order, and a side that has        *)
(*       noticed the end of the other side's page reads nothing more from  *)
(*       it (NoStaleDelivery, SessionIsolation; "no delivery after         *)
(*       close()").                                                        *)
(*   E2. Each side eventually notices that the other side's page ended:    *)
(*       Web Lock grant, the closed-window watch, the heartbeat, or the    *)
(*       handshake timeout (HandshakeConverges, R18, R19). It cannot tell  *)
(*       a reload from an end for good by that alone.                      *)
(*   E3. A call on a session settles when the call is answered or the      *)
(*       caller notices the end of the session (EventualSettle).           *)
(*                                                                         *)
(* What is new here is only the tree's own messages (ask, close, release,  *)
(* yes, no, closed), the goodbye a page leaves its children when it ends   *)
(* (best effort: WebKit drops a BroadcastChannel post from 'pagehide' in   *)
(* about 1 of 6 to 12 closes, measured in browser/platform.spec.ts), and   *)
(* what each window does with them. Modelling the edges' handshakes here   *)
(* would multiply Iwpc.tla's 10^5 states per edge across three edges.      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
    HasB,           \* the root has a second child "b"
    Bound,          \* children whose lifetime is bound to their parent
    ReloadPolicy,   \* "close": a parent's reload ends bound children;
                    \* "keep": they wait for the same tab and are re-adopted
    Reloaders,      \* windows that may reload
    MaxReloads,     \* reloads in a behaviour
    Enders,         \* windows the user may close (or that may crash)
    MaxRequests,    \* close requests in a behaviour
    Targets,        \* windows a close request may target (its parent asks)
    Forcing,        \* {FALSE}, {TRUE} or both: which requests are forced
    Calls,          \* children their parent calls (one call each)
    MutantTrustGoodbye,
    MutantPartialClose,
    MutantOpenWhileHeld,
    MutantCloseUnbound,
    MutantTopDown,
    MutantDropCalls,
    MutantGoneBlocks,
    MutantKeepHeld,
    MutantNoOrphanTimer,
    MutantForcedEndsWithPage

(* The tree: a root r, its children a (and b), a's child g. *)
W == IF HasB THEN {"r", "a", "b", "g"} ELSE {"r", "a", "g"}
NonRoot == W \ {"r"}
Par == [w \in NonRoot |-> IF w = "g" THEN "a" ELSE "r"]
Kids(p) == {c \in NonRoot : Par[c] = p}
Req == 1..MaxRequests

(* The windows whose lifetime ends with t's: t and its bound descendants. *)
RECURSIVE BoundSubtree(_)
BoundSubtree(t) == {t} \cup UNION {BoundSubtree(c) : c \in Kids(t) \cap Bound}

ASSUME Bound \subseteq {"a", "b", "g"} /\ ReloadPolicy \in {"close", "keep"}
ASSUME Reloaders \subseteq {"r", "a"} /\ Enders \subseteq {"r", "a", "b", "g"}
ASSUME Targets \subseteq {"a", "b", "g"} /\ Calls \subseteq {"a", "b", "g"}
ASSUME Forcing \subseteq BOOLEAN /\ Forcing # {}

VARIABLES
    st,       \* [W -> {"unborn","live","reloading","gone"}]; gone = for good
    page,     \* [W -> Nat] the window's current page (bumped by a reload)
    reloads,  \* reloads so far
    cv,       \* [NonRoot -> ...] the child's side of its edge:
              \*   "none" not connected (unborn, or orphaned while unbound),
              \*   "up" connected, "waiting" for its parent's page to come
              \*   back, "lost" bound to a parent that is gone: must close
    ep,       \* [NonRoot -> Nat] the parent page the child is connected to
    pv,       \* [NonRoot -> BOOLEAN] the parent's side: child connected
    ec,       \* [NonRoot -> Nat] the child page the parent is connected to
    note,     \* [NonRoot -> {"none","gone","reload"}] the goodbye the
              \* parent's last page left (may be lost)
    down,     \* [NonRoot -> Seq] parent -> child messages on the edge
    up,       \* [NonRoot -> Seq] child -> parent messages on the edge
    phase,    \* [Req -> {"none","asking","closing","aborted","done","dead"}]
    target,   \* [Req -> NonRoot \cup {"-"}]
    opage,    \* [Req -> Nat] the asking page of the target's parent
    forced,   \* [Req -> BOOLEAN]
    rs,       \* [Req -> [W -> {"idle","asked","accepted","yes","no","closing"}]]
    fw,       \* [Req -> [W -> SUBSET NonRoot]] children the ask went to
    cl,       \* [Req -> [W -> SUBSET NonRoot]] children the close went to
    got,      \* [Req -> [NonRoot -> {"none","yes","no"}]] answers read
    cd,       \* [NonRoot -> {"idle","pending","settled"}] parent's call
    \* Ghosts (read only by the properties):
    closedBy, \* [W -> 0..MaxRequests] the request that closed it directly (0: none)
    cause,    \* [W -> 0..MaxRequests] the request a close traces back to (0: none)
    consent,  \* [Req -> SUBSET W] answered yes, or its page ended while asked
    skipped,  \* [Req -> SUBSET W] bound, between pages when its parent was asked
    refusing, \* [Req -> SUBSET W] answered no, and that page still lives
    early     \* a window closed for a request before a child it told to close

vars == <<st, page, reloads, cv, ep, pv, ec, note, down, up, phase, target,
          opage, forced, rs, fw, cl, got, cd, closedBy, cause, consent,
          skipped, refusing, early>>
reqVars == <<phase, target, opage, forced, rs, fw, cl, got>>
ghostVars == <<closedBy, cause, consent, skipped, refusing, early>>

Msg(k, m) == [k |-> k, m |-> m]
Active == {"asked", "accepted", "yes", "no"}

(* The release messages a window owes its children for requests ks. *)
RECURSIVE Releases(_, _, _, _)
Releases(c, d, ks, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF i \in ks /\ d \in fw[i][c] THEN << Msg(i, "release") >> ELSE << >>)
         \o Releases(c, d, ks, i + 1)

(* What a parent in the middle of requests tells a child that connects   *)
(* to it: asked windows ask a bound child too (R-T2); a window closing    *)
(* for k tells a child it had told to close (its consent outlives its     *)
(* page, R-T3).                                                           *)
(* The asking page of request k still lives. *)
OriginLives(k) ==
    target[k] # "-" /\ st[Par[target[k]]] = "live"
    /\ page[Par[target[k]]] = opage[k]

(* A forced close is about the window, not its page (T11): while the page *)
(* that forced it lives, the target window is to close, whatever page it  *)
(* shows when it reconnects.                                              *)
Dooms(k, c) ==
    /\ ~MutantForcedEndsWithPage
    /\ forced[k] /\ target[k] = c /\ phase[k] \in {"closing", "done"}
    /\ OriginLives(k)

(* Requests that end when their target's page is seen to end. *)
EndsWithPage(k) == ~forced[k] \/ MutantForcedEndsWithPage

(* Forced closes first, then the parent's own parts, each in request     *)
(* order (the order the requests reached the parent).                    *)
RECURSIVE Doomed(_, _), Parts(_, _, _)
Doomed(c, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF Dooms(i, c) THEN << Msg(i, "close") >> ELSE << >>)
         \o Doomed(c, i + 1)
Parts(p, c, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF rs[i][p] \in {"asked", "accepted"} /\ c \in Bound
          THEN << Msg(i, "ask") >>
          ELSE IF rs[i][p] = "closing" /\ c \in cl[i][p]
               THEN << Msg(i, "close") >> ELSE << >>)
         \o Parts(p, c, i + 1)
Rejoin(p, c) == Doomed(c, 1) \o Parts(p, c, 1)

(* A window takes part in a close request: it opens no new children. *)
Held(w) == \E k \in Req : rs[k][w] \in Active \cup {"closing"}

(* The child's session with its parent's current page is up. *)
Linked(c) == cv[c] = "up" /\ st[c] = "live" /\ st[Par[c]] = "live"
             /\ ep[c] = page[Par[c]] /\ pv[c] /\ ec[c] = page[c]

BoundLinked(w) == {c \in Kids(w) \cap Bound : pv[c]}

(* w and every child it asked agree, given the next values of rs, pv and *)
(* got. A child that is gone or disconnected counts as yes: it is closing *)
(* anyway, or between pages (R-T3).                                       *)
Ready(k, w, rs1, pv1, got1) ==
    /\ rs1[k][w] = "accepted"
    /\ \A d \in fw[k][w] : got1[k][d] = "yes" \/ (~pv1[d] /\ ~MutantGoneBlocks)

RECURSIVE Yeses(_, _, _, _, _)
Yeses(w, rs1, pv1, got1, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF Ready(i, w, rs1, pv1, got1) THEN << Msg(i, "yes") >> ELSE << >>)
         \o Yeses(w, rs1, pv1, got1, i + 1)

(* AnswerYes: w says yes to its parent in the same step that made it     *)
(* ready, in request order (sets rs', up' and consent').                  *)
AnswerYes(w, rs1, pv1, got1, up1) ==
    /\ rs' = [k \in Req |->
                IF Ready(k, w, rs1, pv1, got1)
                THEN [rs1[k] EXCEPT ![w] = "yes"] ELSE rs1[k]]
    /\ up' = IF w \in NonRoot
             THEN [up1 EXCEPT ![w] = @ \o Yeses(w, rs1, pv1, got1, 1)]
             ELSE up1
    /\ consent' = [k \in Req |->
                     IF Ready(k, w, rs1, pv1, got1)
                     THEN consent[k] \cup {w} ELSE consent[k]]

TypeOK ==
    /\ st \in [W -> {"unborn", "live", "reloading", "gone"}]
    /\ st["r"] # "unborn"
    /\ page \in [W -> 0..MaxReloads] /\ reloads \in 0..MaxReloads
    /\ cv \in [NonRoot -> {"none", "up", "waiting", "lost"}]
    /\ ep \in [NonRoot -> 0..MaxReloads] /\ ec \in [NonRoot -> 0..MaxReloads]
    /\ pv \in [NonRoot -> BOOLEAN]
    /\ note \in [NonRoot -> {"none", "gone", "reload"}]
    /\ phase \in [Req -> {"none", "asking", "closing", "aborted", "done", "dead"}]
    /\ target \in [Req -> NonRoot \cup {"-"}]
    /\ forced \in [Req -> BOOLEAN]
    /\ rs \in [Req -> [W -> {"idle", "asked", "accepted", "yes", "no", "closing"}]]
    /\ got \in [Req -> [NonRoot -> {"none", "yes", "no"}]]
    /\ cd \in [NonRoot -> {"idle", "pending", "settled"}]
    /\ closedBy \in [W -> 0..MaxRequests]
    /\ cause \in [W -> 0..MaxRequests]

Init ==
    /\ st = [w \in W |-> IF w = "r" THEN "live" ELSE "unborn"]
    /\ page = [w \in W |-> 0] /\ reloads = 0
    /\ cv = [c \in NonRoot |-> "none"]
    /\ ep = [c \in NonRoot |-> 0] /\ ec = [c \in NonRoot |-> 0]
    /\ pv = [c \in NonRoot |-> FALSE]
    /\ note = [c \in NonRoot |-> "none"]
    /\ down = [c \in NonRoot |-> << >>] /\ up = [c \in NonRoot |-> << >>]
    /\ phase = [k \in Req |-> "none"] /\ target = [k \in Req |-> "-"]
    /\ opage = [k \in Req |-> 0] /\ forced = [k \in Req |-> FALSE]
    /\ rs = [k \in Req |-> [w \in W |-> "idle"]]
    /\ fw = [k \in Req |-> [w \in W |-> {}]]
    /\ cl = [k \in Req |-> [w \in W |-> {}]]
    /\ got = [k \in Req |-> [c \in NonRoot |-> "none"]]
    /\ cd = [c \in NonRoot |-> "idle"]
    /\ closedBy = [w \in W |-> 0] /\ cause = [w \in W |-> 0]
    /\ consent = [k \in Req |-> {}] /\ skipped = [k \in Req |-> {}]
    /\ refusing = [k \in Req |-> {}]
    /\ early = FALSE

-----------------------------------------------------------------------------
(* Opening and calling. *)

(* The parent opens (or attaches) child w; the handshake is Iwpc.tla's. A  *)
(* window taking part in a close request opens nothing (R-T1).             *)
Open(w) ==
    /\ st[w] = "unborn" /\ st[Par[w]] = "live"
    /\ IF MutantOpenWhileHeld THEN TRUE ELSE ~Held(Par[w])
    /\ st' = [st EXCEPT ![w] = "live"]
    /\ cv' = [cv EXCEPT ![w] = "up"] /\ ep' = [ep EXCEPT ![w] = page[Par[w]]]
    /\ pv' = [pv EXCEPT ![w] = TRUE] /\ ec' = [ec EXCEPT ![w] = page[w]]
    /\ UNCHANGED <<page, reloads, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

Call(w) ==
    /\ w \in Calls /\ cd[w] = "idle" /\ Linked(w)
    /\ cd' = [cd EXCEPT ![w] = "pending"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

Respond(w) ==
    /\ cd[w] = "pending" /\ Linked(w)
    /\ cd' = [cd EXCEPT ![w] = "settled"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

-----------------------------------------------------------------------------
(* A page ends: closed, crashed, navigated away, or reloading.             *)
(*                                                                         *)
(* Messages to the page are gone with it; messages it already sent stay    *)
(* queued for a receiver that has not noticed yet (E1). Its children get a *)
(* goodbye saying "gone" or "reload", each of which may be lost. Its own   *)
(* call to a child dies with it; its requests die with it; its part in     *)
(* other windows' requests, the children it forwarded to and the answers   *)
(* it read are forgotten (the next page knows nothing), but                *)
(* a page that ends while asked counts as consent (R-T3).                  *)

PageEnds(w, kind, last) ==
    LET linkedKids == {c \in Kids(w) : cv[c] = "up" /\ ep[c] = page[w]}
    IN
    /\ \E lost \in SUBSET linkedKids :
         note' = [c \in NonRoot |->
                    IF c \in linkedKids \ lost THEN kind ELSE note[c]]
    /\ down' = IF w \in NonRoot THEN [down EXCEPT ![w] = << >>] ELSE down
    /\ up' = [c \in NonRoot |-> IF c \in Kids(w) THEN << >>
                               ELSE IF c = w THEN up[c] \o last ELSE up[c]]
    /\ cd' = [c \in NonRoot |->
                IF c \in Kids(w) /\ cd[c] = "pending" THEN "settled" ELSE cd[c]]
    /\ phase' = [k \in Req |->
                   IF phase[k] \in {"asking", "closing"} /\ target[k] # "-"
                      /\ Par[target[k]] = w
                   THEN "dead" ELSE phase[k]]
    /\ rs' = [k \in Req |-> [rs[k] EXCEPT ![w] = "idle"]]
    /\ fw' = [k \in Req |-> [fw[k] EXCEPT ![w] = {}]]
    /\ cl' = [k \in Req |-> [cl[k] EXCEPT ![w] = {}]]
    /\ got' = [k \in Req |->
                 [c \in NonRoot |-> IF c \in Kids(w) THEN "none" ELSE got[k][c]]]
    /\ consent' = [k \in Req |->
                     IF rs[k][w] \in {"asked", "accepted", "yes"}
                     THEN consent[k] \cup {w} ELSE consent[k]]
    /\ refusing' = [k \in Req |-> refusing[k] \ {w}]
    /\ pv' = [c \in NonRoot |-> IF c \in Kids(w) THEN FALSE ELSE pv[c]]
    /\ cv' = IF w \in NonRoot /\ cv[w] = "up" /\ kind = "reload"
             THEN [cv EXCEPT ![w] = "waiting"] ELSE cv

(* The user closes the window, or it crashes: its page ends for good. *)
End(w) ==
    /\ w \in Enders /\ st[w] \in {"live", "reloading"}
    /\ st' = [st EXCEPT ![w] = "gone"]
    /\ IF st[w] = "live" THEN PageEnds(w, "gone", << >>)
       ELSE /\ UNCHANGED <<note, down, up, cd, pv, cv, rs, consent, refusing>>
            /\ UNCHANGED <<phase, fw, cl, got>>
    /\ UNCHANGED <<page, reloads, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<closedBy, cause, skipped, early>>

Reload(w) ==
    /\ w \in Reloaders /\ reloads < MaxReloads /\ st[w] = "live"
    /\ st' = [st EXCEPT ![w] = "reloading"] /\ reloads' = reloads + 1
    /\ PageEnds(w, "reload", << >>)
    /\ UNCHANGED <<page, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<closedBy, cause, skipped, early>>

Load(w) ==
    /\ st[w] = "reloading"
    /\ st' = [st EXCEPT ![w] = "live"] /\ page' = [page EXCEPT ![w] = @ + 1]
    /\ UNCHANGED <<reloads, cv, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

-----------------------------------------------------------------------------
(* Noticing the other side's end (E2).                                     *)

(* The child notices its parent's page ended. It drops what the old page  *)
(* still had queued for it, lets go of the requests that page asked it     *)
(* about (telling its own children), and then: a bound child whose parent  *)
(* is gone closes; under "keep", a child that was not told "gone" waits    *)
(* for the same tab to come back; an unbound child becomes a root.         *)
ChildDetect(c) ==
    LET p == Par[c]
        parentEnded == st[p] # "live" \/ ep[c] # page[p]
        told == note[c]
        waits == ReloadPolicy = "keep" /\ told # "gone"
        next == IF waits THEN "waiting"
                ELSE IF c \in Bound
                     THEN (IF MutantTrustGoodbye /\ told = "none"
                           THEN "none" ELSE "lost")
                     ELSE "none"
        releasing == IF MutantKeepHeld THEN {}
                     ELSE {k \in Req : rs[k][c] \in Active}
    IN
    /\ cv[c] = "up" /\ st[c] = "live" /\ parentEnded
    /\ cv' = [cv EXCEPT ![c] = next]
    /\ note' = [note EXCEPT ![c] = "none"]
    /\ rs' = [k \in Req |->
                IF k \in releasing THEN [rs[k] EXCEPT ![c] = "idle"] ELSE rs[k]]
    \* A part let go leaves nothing behind.
    /\ fw' = [k \in Req |->
                IF k \in releasing THEN [fw[k] EXCEPT ![c] = {}] ELSE fw[k]]
    /\ got' = [k \in Req |->
                 IF k \in releasing
                 THEN [d \in NonRoot |-> IF d \in Kids(c) THEN "none" ELSE got[k][d]]
                 ELSE got[k]]
    /\ down' = [d \in NonRoot |->
                  IF d = c THEN << >>
                  ELSE IF Par[d] = c /\ pv[d]
                       THEN down[d] \o Releases(c, d, releasing, 1)
                       ELSE down[d]]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, up, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED ghostVars

(* The parent notices its child's page ended: the child is no longer     *)
(* connected, the parent's call to it is rejected (E3). A request whose   *)
(* target that was ends.                                                  *)
ParentDetect(c) ==
    /\ pv[c] /\ (st[c] # "live" \/ ec[c] # page[c])
    /\ pv' = [pv EXCEPT ![c] = FALSE]
    /\ AnswerYes(Par[c], rs, pv', got, [up EXCEPT ![c] = << >>])
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ phase' = [k \in Req |->
                   IF target[k] = c /\ phase[k] \in {"asking", "closing"}
                      /\ EndsWithPage(k)
                   THEN "done" ELSE phase[k]]
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note, down>>
    /\ UNCHANGED <<target, opage, forced, fw, cl, got>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early>>

(* A child waiting for its parent connects to the parent's current page: *)
(* after its own reload, or (policy "keep") after its parent's.          *)
Readopt(c) ==
    /\ cv[c] = "waiting" /\ st[c] = "live" /\ st[Par[c]] = "live"
    /\ cv' = [cv EXCEPT ![c] = "up"] /\ ep' = [ep EXCEPT ![c] = page[Par[c]]]
    /\ pv' = [pv EXCEPT ![c] = TRUE] /\ ec' = [ec EXCEPT ![c] = page[c]]
    /\ down' = [down EXCEPT ![c] = Rejoin(Par[c], c)]
    /\ up' = [up EXCEPT ![c] = << >>]
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ fw' = [k \in Req |->
                IF rs[k][Par[c]] \in {"asked", "accepted"} /\ c \in Bound
                THEN [fw[k] EXCEPT ![Par[c]] = @ \cup {c}] ELSE fw[k]]
    /\ got' = [k \in Req |->
                 IF rs[k][Par[c]] \in {"asked", "accepted"} /\ c \in Bound
                 THEN [got[k] EXCEPT ![c] = "none"] ELSE got[k]]
    \* The old page was the target of a request: that request ends with it,
    \* unless it was forced (Rejoin tells the new page to close).
    /\ phase' = [k \in Req |->
                   IF target[k] = c /\ phase[k] \in {"asking", "closing"}
                      /\ EndsWithPage(k)
                   THEN "done" ELSE phase[k]]
    /\ UNCHANGED <<st, page, reloads, note>>
    /\ UNCHANGED <<target, opage, forced, rs, cl>>
    /\ UNCHANGED ghostVars

(* Nobody came back in time: a bound child must close, an unbound one is *)
(* a root from now on.                                                    *)
OrphanTimeout(c) ==
    /\ ~MutantNoOrphanTimer
    /\ cv[c] = "waiting" /\ st[c] = "live"
    \* A live parent answers a reconnecting child (R19); the timer is for a
    \* parent page that is gone or reloading.
    /\ st[Par[c]] # "live"
    /\ cv' = [cv EXCEPT ![c] = IF c \in Bound THEN "lost" ELSE "none"]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

(* A bound child whose parent is gone closes, which in turn ends its own *)
(* page: the cascade runs down one level at a time.                       *)
Cascade(c) ==
    /\ cv[c] = "lost" /\ st[c] = "live"
    /\ st' = [st EXCEPT ![c] = "gone"]
    /\ PageEnds(c, "gone", << >>)
    /\ cause' = [cause EXCEPT ![c] =
                   IF st[Par[c]] = "gone" THEN cause[Par[c]] ELSE 0]
    /\ UNCHANGED <<page, reloads, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<closedBy, skipped, early>>

-----------------------------------------------------------------------------
(* The close request: phase 1 asks the closing set, phase 2 closes it,    *)
(* leaves first. A forced request skips phase 1.                          *)

(* The parent of t asks t's closing set (or, forced, closes it). *)
Request(k, t, f) ==
    /\ phase[k] = "none" /\ t \in Targets /\ f \in Forcing
    /\ IF k = 1 THEN TRUE ELSE phase[k - 1] # "none"
    /\ Linked(t)
    /\ phase' = [phase EXCEPT ![k] = IF f THEN "closing" ELSE "asking"]
    /\ target' = [target EXCEPT ![k] = t]
    /\ opage' = [opage EXCEPT ![k] = page[Par[t]]]
    /\ forced' = [forced EXCEPT ![k] = f]
    /\ down' = [down EXCEPT ![t] = Append(@, Msg(k, IF f THEN "close" ELSE "ask"))]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, up, cd>>
    /\ UNCHANGED <<rs, fw, cl, got>> /\ UNCHANGED ghostVars

(* Children a message forwarded from w goes to. *)
SendDown(kids, m) ==
    [d \in NonRoot |-> IF d \in kids THEN Append(down[d], m) ELSE down[d]]

(* The child c reads the next message from its parent. *)
DeliverDown(c) ==
    LET m == Head(down[c])
        k == m.k
        rest == [down EXCEPT ![c] = Tail(@)]
        kids == BoundLinked(c)
        between == {d \in Kids(c) \cap Bound : st[d] \in {"live", "reloading"} /\ ~pv[d]}
        closeTo == IF MutantCloseUnbound
                   THEN {d \in Kids(c) : pv[d]}
                   ELSE IF forced[k] THEN kids
                        ELSE {d \in fw[k][c] : got[k][d] = "yes" /\ pv[d]}
    IN
    /\ down[c] # << >> /\ st[c] = "live" /\ cv[c] = "up"
    /\ CASE m.m = "ask" ->
              /\ rs' = [rs EXCEPT ![k][c] = "asked"]
              /\ fw' = [fw EXCEPT ![k][c] = kids]
              /\ skipped' = [skipped EXCEPT ![k] = @ \cup between]
              /\ down' = [SendDown(kids, Msg(k, "ask")) EXCEPT ![c] = Tail(down[c])]
              /\ UNCHANGED <<cl, st, closedBy, cause, early, got>> /\ up' = up
              /\ UNCHANGED <<pv, cd, note, page>>
         [] m.m = "close" ->
              /\ rs' = [rs EXCEPT ![k][c] = "closing"]
              /\ cl' = [cl EXCEPT ![k][c] = closeTo]
              /\ down' = [SendDown(closeTo, Msg(k, "close")) EXCEPT ![c] = Tail(down[c])]
              /\ UNCHANGED <<fw, skipped, st, closedBy, cause, early, got>> /\ up' = up
              /\ UNCHANGED <<pv, cd, note, page>>
         [] m.m = "release" /\ MutantPartialClose /\ rs[k][c] = "yes" ->
              \* The mutant closes those that said yes after a refusal.
              /\ rs' = [rs EXCEPT ![k][c] = "closing"]
              /\ cl' = [cl EXCEPT ![k][c] = {d \in fw[k][c] : got[k][d] = "yes" /\ pv[d]}]
              /\ down' = [SendDown({d \in fw[k][c] : got[k][d] = "yes" /\ pv[d]},
                                   Msg(k, "release"))
                          EXCEPT ![c] = Tail(down[c])]
              /\ UNCHANGED <<fw, skipped, st, closedBy, cause, early, got>> /\ up' = up
              /\ UNCHANGED <<pv, cd, note, page>>
         [] m.m = "release" /\ ~(MutantPartialClose /\ rs[k][c] = "yes") ->
              \* Only an active part lets go (a closing window closes anyway),
              \* and it leaves nothing behind.
              /\ IF rs[k][c] \in Active
                 THEN /\ rs' = [rs EXCEPT ![k][c] = "idle"]
                      /\ fw' = [fw EXCEPT ![k][c] = {}]
                      /\ got' = [got EXCEPT ![k] =
                                   [d \in NonRoot |->
                                      IF d \in Kids(c) THEN "none" ELSE @[d]]]
                      /\ down' = [SendDown({d \in fw[k][c] : pv[d]}, Msg(k, "release"))
                                  EXCEPT ![c] = Tail(down[c])]
                 ELSE /\ down' = rest /\ UNCHANGED <<rs, fw, got>>
              /\ UNCHANGED <<cl, skipped, st, closedBy, cause, early>> /\ up' = up
              /\ UNCHANGED <<pv, cd, note, page>>
    /\ UNCHANGED <<reloads, cv, ep, ec, phase, target, opage, forced>>
    /\ UNCHANGED <<consent, refusing>>

(* The window's own answer (its onCloseRequest, or a timeout that says no). *)
Decide(k, w, yes) ==
    /\ rs[k][w] = "asked" /\ st[w] = "live"
    /\ IF yes
       THEN /\ AnswerYes(w, [rs EXCEPT ![k][w] = "accepted"], pv, got, up)
            /\ UNCHANGED refusing
       ELSE /\ rs' = [rs EXCEPT ![k][w] = "no"]
            /\ up' = [up EXCEPT ![w] = Append(@, Msg(k, "no"))]
            /\ refusing' = [refusing EXCEPT ![k] = @ \cup {w}]
            /\ UNCHANGED consent
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, fw, cl, got>>
    /\ UNCHANGED <<closedBy, cause, skipped, early>>

(* A window told to close for k closes once every child it told is gone *)
(* or disconnected (leaves first), and tells its parent.                *)
CloseLeaf(k, w) ==
    /\ rs[k][w] = "closing" /\ st[w] = "live"
    /\ IF MutantTopDown THEN TRUE ELSE \A d \in cl[k][w] : ~pv[d]
    /\ early' = (early \/ \E d \in cl[k][w] :
                   st[d] = "live" /\ cv[d] = "up" /\ ep[d] = page[w])
    /\ st' = [st EXCEPT ![w] = "gone"]
    /\ PageEnds(w, "gone", << Msg(k, "closed") >>)
    /\ closedBy' = [closedBy EXCEPT ![w] = k]
    /\ cause' = [cause EXCEPT ![w] = k]
    /\ UNCHANGED <<page, reloads, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<skipped>>

(* The parent reads the next message from child c. *)
DeliverUp(c) ==
    LET p == Par[c]
        m == Head(up[c])
        k == m.k
        rest == [up EXCEPT ![c] = Tail(@)]
        origin == target[k] = c
    IN
    /\ up[c] # << >> /\ st[p] = "live" /\ pv[c]
    \* The asking window reads its target's answer; a window passing the
    \* request down records its children's answers while it waits for them.
    /\ CASE m.m = "yes" ->
              /\ IF origin
                 THEN /\ IF phase[k] = "asking"
                         THEN /\ phase' = [phase EXCEPT ![k] = "closing"]
                              /\ down' = [down EXCEPT ![c] = Append(@, Msg(k, "close"))]
                         ELSE UNCHANGED <<phase, down>>
                      /\ up' = rest /\ UNCHANGED <<got, rs, consent>>
                 ELSE IF rs[k][p] \in {"asked", "accepted"}
                      THEN /\ got' = [got EXCEPT ![k][c] = "yes"]
                           /\ AnswerYes(p, rs, pv, got', rest)
                           /\ UNCHANGED <<phase, down>>
                      ELSE /\ up' = rest
                           /\ UNCHANGED <<got, rs, phase, down, consent>>
              /\ UNCHANGED <<pv, cd>>
         [] m.m = "no" ->
              /\ IF origin
                 THEN /\ IF phase[k] = "asking"
                         THEN /\ phase' = [phase EXCEPT ![k] = "aborted"]
                              /\ down' = [down EXCEPT ![c] = Append(@, Msg(k, "release"))]
                         ELSE UNCHANGED <<phase, down>>
                      /\ up' = rest /\ UNCHANGED <<got, rs>>
                 ELSE IF rs[k][p] \in {"asked", "accepted"}
                      THEN /\ got' = [got EXCEPT ![k][c] = "no"]
                           /\ rs' = [rs EXCEPT ![k][p] = "no"]
                           /\ up' = [rest EXCEPT ![p] = Append(@, Msg(k, "no"))]
                           /\ UNCHANGED <<phase, down>>
                      ELSE /\ up' = rest /\ UNCHANGED <<got, rs, phase, down>>
              /\ UNCHANGED <<pv, cd, consent>>
         [] m.m = "closed" ->
              /\ pv' = [pv EXCEPT ![c] = FALSE]
              /\ cd' = IF MutantDropCalls THEN cd
                       ELSE [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
              \* Every request on c ends, not only k.
              /\ phase' = [j \in Req |->
                             IF target[j] = c /\ phase[j] \in {"asking", "closing"}
                             THEN "done" ELSE phase[j]]
              /\ AnswerYes(p, rs, pv', got, rest)
              /\ UNCHANGED <<got, down>>
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note>>
    /\ UNCHANGED <<target, opage, forced, fw, cl>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early>>

(* A forced close whose target's page ended and has not come back: the   *)
(* parent stops waiting and reports the window closed; should the window  *)
(* reconnect while the asking page lives, it is told to close (Dooms).    *)
ForcedGiveUp(k) ==
    /\ forced[k] /\ phase[k] = "closing" /\ ~pv[target[k]] /\ OriginLives(k)
    /\ ~MutantForcedEndsWithPage
    /\ phase' = [phase EXCEPT ![k] = "done"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED <<target, opage, forced, rs, fw, cl, got>>
    /\ UNCHANGED ghostVars

-----------------------------------------------------------------------------

Next ==
    \/ \E w \in NonRoot : Open(w) \/ Call(w) \/ Respond(w)
    \/ \E w \in W : End(w) \/ Reload(w) \/ Load(w)
    \/ \E c \in NonRoot : ChildDetect(c) \/ ParentDetect(c) \/ Readopt(c)
                          \/ OrphanTimeout(c) \/ Cascade(c)
                          \/ DeliverDown(c) \/ DeliverUp(c)
    \/ \E k \in Req, t \in NonRoot, f \in BOOLEAN : Request(k, t, f)
    \/ \E k \in Req, w \in W, y \in BOOLEAN : Decide(k, w, y)
    \/ \E k \in Req, w \in W : CloseLeaf(k, w)
    \/ \E k \in Req : ForcedGiveUp(k)

(* The protocol's own steps are weakly fair; the user's are not (a user  *)
(* need never open, call, ask, reload or close). A window's answer to a  *)
(* close request is fair: onCloseRequest answers, or its timeout does.   *)
Fairness ==
    /\ \A w \in W : WF_vars(Load(w))
    /\ \A c \in NonRoot :
         /\ WF_vars(ChildDetect(c)) /\ WF_vars(ParentDetect(c))
         /\ WF_vars(Readopt(c)) /\ WF_vars(OrphanTimeout(c))
         /\ WF_vars(Cascade(c)) /\ WF_vars(DeliverDown(c))
         /\ WF_vars(DeliverUp(c)) /\ WF_vars(Respond(c))
    /\ \A k \in Req, w \in W :
         /\ WF_vars(\E y \in BOOLEAN : Decide(k, w, y))
         /\ WF_vars(CloseLeaf(k, w))
    /\ \A k \in Req : WF_vars(ForcedGiveUp(k))

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties *)

(* P1. A request refused by a page that still lives has closed nothing:  *)
(* not the refuser, not a window above it (whose close would take the     *)
(* refuser with it), not one beside it. A refusal whose page ends before  *)
(* it is read is void (R-T4).                                             *)
RefusalClosesNothing ==
    \A k \in Req, w \in W : refusing[k] # {} => cause[w] # k

(* P2. A request that is not forced closes, directly or through the       *)
(* binding, only windows that consented, or that were between pages (and  *)
(* so could not be asked) when their parent was asked.                     *)
NoUnaskedClose ==
    \A k \in Req, w \in W :
        cause[w] = k /\ ~forced[k] => w \in consent[k] \cup skipped[k]

(* P3. A request closes directly only windows in its target's closing set. *)
ClosingSetOnly ==
    \A k \in Req, w \in W :
        closedBy[w] = k => target[k] # "-" /\ w \in BoundSubtree(target[k])

(* P4. Leaves first: a window closes for a request only after every child  *)
(* it told to close has closed.                                            *)
LeavesFirst == ~early

(* P5. Every bound descendant of a window that ended for good closes. *)
CascadeCloses ==
    \A c \in NonRoot \cap Bound :
        [](st[Par[c]] = "gone" /\ st[c] # "unborn" => <>(st[c] = "gone"))

(* P6. No call is left pending, cascade or not. *)
CallsSettle ==
    \A c \in NonRoot : [](cd[c] = "pending" => <>(cd[c] = "settled"))

(* P7. Every close request ends: aborted, done, or dead with its page. *)
RequestCompletes ==
    \A k \in Req :
        [](phase[k] \in {"asking", "closing"}
             => <>(phase[k] \in {"aborted", "done", "dead"}))

(* P8. A window held by a request is let go, or closes. *)
HeldReleased ==
    \A k \in Req, w \in W :
        [](rs[k][w] # "idle" => <>(rs[k][w] = "idle" \/ st[w] = "gone"))

(* P9. A child waiting for its parent is re-adopted, orphaned, or closes. *)
OrphanResolves ==
    \A c \in NonRoot :
        [](cv[c] = "waiting" /\ st[c] = "live"
             => <>(cv[c] # "waiting" \/ st[c] # "live"))

(* P10. A forced close of a window ends with that window closed, unless *)
(* the page that forced it ends first.                                  *)
ForcedCloseCloses ==
    \A k \in Req :
        [](forced[k] /\ phase[k] \in {"closing", "done"}
             => <>(target[k] # "-"
                   /\ (st[target[k]] = "gone" \/ ~OriginLives(k))))

=============================================================================
