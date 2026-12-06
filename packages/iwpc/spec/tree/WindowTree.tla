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
(*   E4. A session between two live pages may drop (a page that hangs     *)
(*       past the heartbeat, a transport that fails): what was in flight   *)
(*       is lost and calls on it are rejected. The peer reconnects to the  *)
(*       same page, or each side gives up after its own timer. A drop is   *)
(*       not a page end: the tree edge follows the pages, not the session. *)
(*                                                                         *)
(* What is new here is only the tree's own messages (ask, close, release,  *)
(* yes, no, closed, unlink), the goodbye a page leaves its children when it ends   *)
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
    MutantForcedEndsWithPage,
    Releasers,      \* children whose edge either side may release (peer.close())
    MaxDrops,       \* session drops between live pages in a behaviour
    MutantReleaseIgnored,
    MutantDropIsEnd,
    MutantNoGiveUp,
    MutantReleaseForgotten,
    MutantReleaseUnsaid,
    MutantReleaseCloses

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
ASSUME Releasers \subseteq {"a", "b", "g"} /\ MaxDrops \in Nat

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
    link,     \* [NonRoot -> {"up","down"}] the edge's session (E4)
    drops,    \* session drops so far
    rel,      \* [NonRoot -> Nat] the parent page that released the child, plus
              \* one (0: none): that page tells the child's next page, or the
              \* session when it is back, that the edge is released (T13)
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
    early,    \* a window closed for a request before a child it told to close
    freed,    \* [NonRoot -> BOOLEAN] the child read its release, or released itself
    gaveUp,   \* [NonRoot -> BOOLEAN] the child gave up on an unreachable parent
    cut       \* [NonRoot -> BOOLEAN] the parent let go of the child while its
              \* page lived: released it, or gave up on it after a drop

vars == <<st, page, reloads, cv, ep, pv, ec, note, down, up, link, drops, rel,
          phase, target, opage, forced, rs, fw, cl, got, cd, closedBy, cause,
          consent, skipped, refusing, early, freed, gaveUp, cut>>
reqVars == <<phase, target, opage, forced, rs, fw, cl, got>>
edgeVars == <<link, drops, rel>>
ghostVars == <<closedBy, cause, consent, skipped, refusing, early, freed, gaveUp,
               cut>>

(* Every message has one shape: ks is the request set of a "sync". *)
Msg(k, m) == [k |-> k, m |-> m, ks |-> {}]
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

(* The page of c's parent that released c still lives. *)
RelLives(c) == rel[c] = page[Par[c]] + 1 /\ st[Par[c]] = "live"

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

(* After a session drop the parent re-sends, from its own state, what the *)
(* child must know (nothing is queued across the gap): a "sync" naming the *)
(* requests it still has on the child (the child lets go of any other     *)
(* part), then its own outstanding requests on the child, then Rejoin.    *)
(* The child ignores what it already has (a repeated ask or close), and   *)
(* re-sends its answers.                                                   *)
Toward(k, p, c) ==
    \/ target[k] = c /\ phase[k] \in {"asking", "closing"}
    \/ Dooms(k, c)
    \/ rs[k][p] \in Active /\ c \in fw[k][p]
    \/ rs[k][p] = "closing" /\ c \in cl[k][p]
RECURSIVE Origins(_, _), Answers(_, _)
Origins(c, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF target[i] = c /\ ~forced[i] /\ phase[i] = "asking"
          THEN << Msg(i, "ask") >>
          ELSE IF target[i] = c /\ ~forced[i] /\ phase[i] = "closing"
               THEN << Msg(i, "close") >> ELSE << >>)
         \o Origins(c, i + 1)
Answers(c, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF rs[i][c] \in {"yes", "no"} THEN << Msg(i, rs[i][c]) >> ELSE << >>)
         \o Answers(c, i + 1)
Sync(p, c) == [k |-> 0, m |-> "sync", ks |-> {k \in Req : Toward(k, p, c)}]
Resync(p, c) == << Sync(p, c) >> \o Origins(c, 1) \o Rejoin(p, c)

(* A window takes part in a close request: it opens no new children. *)
Held(w) == \E k \in Req : rs[k][w] \in Active \cup {"closing"}

(* The child's session with its parent's current page is up. *)
SessionUp(c) == link[c] = "up" /\ cv[c] = "up" /\ st[c] = "live"
                /\ st[Par[c]] = "live" /\ ep[c] = page[Par[c]] /\ ec[c] = page[c]
Linked(c) == SessionUp(c) /\ pv[c]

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
    /\ link \in [NonRoot -> {"up", "down"}] /\ drops \in 0..MaxDrops
    /\ phase \in [Req -> {"none", "asking", "closing", "aborted", "done", "dead",
                          "released"}]
    /\ target \in [Req -> NonRoot \cup {"-"}]
    /\ forced \in [Req -> BOOLEAN]
    /\ rs \in [Req -> [W -> {"idle", "asked", "accepted", "yes", "no", "closing"}]]
    /\ got \in [Req -> [NonRoot -> {"none", "yes", "no"}]]
    /\ cd \in [NonRoot -> {"idle", "pending", "settled"}]
    /\ closedBy \in [W -> 0..MaxRequests]
    /\ cause \in [W -> 0..MaxRequests]
    /\ freed \in [NonRoot -> BOOLEAN] /\ gaveUp \in [NonRoot -> BOOLEAN]
    /\ cut \in [NonRoot -> BOOLEAN]
    /\ rel \in [NonRoot -> Nat]

Init ==
    /\ st = [w \in W |-> IF w = "r" THEN "live" ELSE "unborn"]
    /\ page = [w \in W |-> 0] /\ reloads = 0
    /\ cv = [c \in NonRoot |-> "none"]
    /\ ep = [c \in NonRoot |-> 0] /\ ec = [c \in NonRoot |-> 0]
    /\ pv = [c \in NonRoot |-> FALSE]
    /\ note = [c \in NonRoot |-> "none"]
    /\ down = [c \in NonRoot |-> << >>] /\ up = [c \in NonRoot |-> << >>]
    /\ link = [c \in NonRoot |-> "up"] /\ drops = 0
    /\ rel = [c \in NonRoot |-> 0]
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
    /\ freed = [c \in NonRoot |-> FALSE] /\ gaveUp = [c \in NonRoot |-> FALSE]
    /\ cut = [c \in NonRoot |-> FALSE]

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
    /\ link' = [link EXCEPT ![w] = "up"] /\ UNCHANGED <<drops, rel>>
    /\ UNCHANGED <<page, reloads, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

Call(w) ==
    /\ w \in Calls /\ cd[w] = "idle" /\ Linked(w)
    /\ cd' = [cd EXCEPT ![w] = "pending"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up>>
    /\ UNCHANGED edgeVars
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

Respond(w) ==
    /\ cd[w] = "pending" /\ Linked(w)
    /\ cd' = [cd EXCEPT ![w] = "settled"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up>>
    /\ UNCHANGED edgeVars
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
    /\ UNCHANGED <<closedBy, cause, skipped, early, freed, gaveUp, cut>>
    /\ UNCHANGED edgeVars

Reload(w) ==
    /\ w \in Reloaders /\ reloads < MaxReloads /\ st[w] = "live"
    /\ st' = [st EXCEPT ![w] = "reloading"] /\ reloads' = reloads + 1
    /\ PageEnds(w, "reload", << >>)
    /\ UNCHANGED <<page, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<closedBy, cause, skipped, early, freed, gaveUp, cut>>
    /\ UNCHANGED edgeVars

Load(w) ==
    /\ st[w] = "reloading"
    /\ st' = [st EXCEPT ![w] = "live"] /\ page' = [page EXCEPT ![w] = @ + 1]
    /\ UNCHANGED <<reloads, cv, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

-----------------------------------------------------------------------------
(* Noticing the other side's end (E2).                                     *)

(* c lets go of its parts in requests ks, leaving nothing behind, and    *)
(* tells its children so; dc is what is left to read from its parent.    *)
LetGo(c, ks, dc) ==
    /\ rs' = [k \in Req |->
                IF k \in ks THEN [rs[k] EXCEPT ![c] = "idle"] ELSE rs[k]]
    /\ fw' = [k \in Req |->
                IF k \in ks THEN [fw[k] EXCEPT ![c] = {}] ELSE fw[k]]
    /\ got' = [k \in Req |->
                 IF k \in ks
                 THEN [d \in NonRoot |-> IF d \in Kids(c) THEN "none" ELSE got[k][d]]
                 ELSE got[k]]
    /\ down' = [d \in NonRoot |->
                  IF d = c THEN dc
                  ELSE IF Par[d] = c /\ pv[d]
                       THEN down[d] \o Releases(c, d, ks, 1)
                       ELSE down[d]]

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
    /\ LetGo(c, releasing, << >>)
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, up, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

(* The parent notices its child's page ended: the child is no longer     *)
(* connected, the parent's call to it is rejected (E3). A request whose   *)
(* target that was ends.                                                  *)
ParentLoses(c) ==
    /\ pv' = [pv EXCEPT ![c] = FALSE]
    /\ AnswerYes(Par[c], rs, pv', got, [up EXCEPT ![c] = << >>])
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ phase' = [k \in Req |->
                   IF target[k] = c /\ phase[k] \in {"asking", "closing"}
                      /\ EndsWithPage(k)
                   THEN "done" ELSE phase[k]]
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note, down>>
    /\ UNCHANGED <<target, opage, forced, fw, cl, got>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early, freed, gaveUp>>
    /\ UNCHANGED edgeVars

ParentDetect(c) ==
    /\ pv[c] /\ (st[c] # "live" \/ ec[c] # page[c])
    /\ ParentLoses(c) /\ UNCHANGED cut

(* A child waiting for its parent connects to the parent's current page: *)
(* after its own reload, or (policy "keep") after its parent's. A page    *)
(* that released the child tells its next page so, and does not take it   *)
(* back (T13).                                                            *)
ReadoptReleased(c) ==
    /\ cv' = [cv EXCEPT ![c] = "up"] /\ ep' = [ep EXCEPT ![c] = page[Par[c]]]
    /\ ec' = [ec EXCEPT ![c] = page[c]]
    /\ link' = [link EXCEPT ![c] = "up"] /\ UNCHANGED <<drops, rel>>
    /\ down' = [down EXCEPT ![c] = << Msg(0, "unlink") >>]
    /\ up' = [up EXCEPT ![c] = << >>]
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ UNCHANGED <<st, page, reloads, note, pv>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

ReadoptBound(c) ==
    /\ cv' = [cv EXCEPT ![c] = "up"] /\ ep' = [ep EXCEPT ![c] = page[Par[c]]]
    /\ pv' = [pv EXCEPT ![c] = TRUE] /\ ec' = [ec EXCEPT ![c] = page[c]]
    /\ link' = [link EXCEPT ![c] = "up"] /\ UNCHANGED <<drops, rel>>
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

(* MutantReleaseCloses: the page that released c answers c's next page  *)
(* by ending the session instead of telling it: c's adopt timer runs out.  *)
ReleaseCloses(c) ==
    /\ cv' = [cv EXCEPT ![c] = IF c \in Bound THEN "lost" ELSE "none"]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

Readopt(c) ==
    /\ cv[c] = "waiting" /\ st[c] = "live" /\ st[Par[c]] = "live"
    /\ IF RelLives(c) /\ MutantReleaseCloses THEN ReleaseCloses(c)
       ELSE IF RelLives(c) /\ ~MutantReleaseForgotten
       THEN ReadoptReleased(c)
       ELSE ReadoptBound(c)

(* Nobody came back in time: a bound child must close, an unbound one is *)
(* a root from now on.                                                    *)
OrphanTimeout(c) ==
    /\ ~MutantNoOrphanTimer
    /\ cv[c] = "waiting" /\ st[c] = "live"
    \* A live parent answers a reconnecting child (R19), a released one as
    \* long as it can come back (ForgetRelease); the timer is for a parent
    \* page that is gone or reloading.
    /\ st[Par[c]] # "live"
    /\ cv' = [cv EXCEPT ![c] = IF c \in Bound THEN "lost" ELSE "none"]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

(* A bound child whose parent is gone closes, which in turn ends its own *)
(* page: the cascade runs down one level at a time.                       *)
Cascade(c) ==
    /\ cv[c] = "lost" /\ st[c] = "live"
    /\ st' = [st EXCEPT ![c] = "gone"]
    /\ PageEnds(c, "gone", << >>)
    /\ cause' = [cause EXCEPT ![c] =
                   IF st[Par[c]] = "gone" THEN cause[Par[c]] ELSE 0]
    /\ UNCHANGED <<page, reloads, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<closedBy, skipped, early, freed, gaveUp, cut>>
    /\ UNCHANGED edgeVars

-----------------------------------------------------------------------------
(* The close request: phase 1 asks the closing set, phase 2 closes it,    *)
(* leaves first. A forced request skips phase 1.                          *)

(* The parent of t asks t's closing set (or, forced, closes it). *)
Request(k, t, f) ==
    /\ phase[k] = "none" /\ t \in Targets /\ f \in Forcing
    /\ IF k = 1 THEN TRUE ELSE phase[k - 1] # "none"
    \* Also while the session is down: Reconnect re-sends it (Resync).
    /\ Linked(t) \/ (link[t] = "down" /\ pv[t] /\ st[Par[t]] = "live")
    /\ phase' = [phase EXCEPT ![k] = IF f THEN "closing" ELSE "asking"]
    /\ target' = [target EXCEPT ![k] = t]
    /\ opage' = [opage EXCEPT ![k] = page[Par[t]]]
    /\ forced' = [forced EXCEPT ![k] = f]
    /\ down' = [down EXCEPT ![t] = Append(@, Msg(k, IF f THEN "close" ELSE "ask"))]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, up, cd>>
    /\ UNCHANGED <<rs, fw, cl, got>> /\ UNCHANGED ghostVars
    /\ UNCHANGED edgeVars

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
    /\ down[c] # << >> /\ st[c] = "live" /\ cv[c] = "up" /\ link[c] = "up"
    /\ m.m \notin {"unlink", "sync"}
    /\ CASE (m.m = "ask" /\ rs[k][c] # "idle") \/ (m.m = "close" /\ rs[k][c] = "closing") ->
              \* A repeat (re-sent after a session drop): already in hand.
              /\ down' = rest /\ up' = up
              /\ UNCHANGED <<rs, fw, cl, got, skipped, st, closedBy, cause, early>>
              /\ UNCHANGED <<pv, cd, note, page>>
         [] m.m = "ask" ->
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
    /\ UNCHANGED <<consent, refusing, freed, gaveUp, cut>> /\ UNCHANGED edgeVars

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
    /\ UNCHANGED <<closedBy, cause, skipped, early, freed, gaveUp, cut>>
    /\ UNCHANGED edgeVars

(* A window told to close for k closes once every child it told is gone *)
(* or disconnected (leaves first), and tells its parent.                *)
CloseLeaf(k, w) ==
    /\ rs[k][w] = "closing" /\ st[w] = "live"
    /\ IF MutantTopDown THEN TRUE ELSE \A d \in cl[k][w] : ~pv[d]
    /\ early' = (early \/ \E d \in cl[k][w] :
                   st[d] = "live" /\ cv[d] = "up" /\ ep[d] = page[w] /\ ~cut[d])
    /\ st' = [st EXCEPT ![w] = "gone"]
    /\ PageEnds(w, "gone", << Msg(k, "closed") >>)
    /\ closedBy' = [closedBy EXCEPT ![w] = k]
    /\ cause' = [cause EXCEPT ![w] = k]
    /\ UNCHANGED <<page, reloads, ep, ec, target, opage, forced>>
    /\ UNCHANGED <<skipped, freed, gaveUp, cut>> /\ UNCHANGED edgeVars

(* The parent reads the next message from child c. *)
DeliverUp(c) ==
    LET p == Par[c]
        m == Head(up[c])
        k == m.k
        rest == [up EXCEPT ![c] = Tail(@)]
        origin == target[k] = c
    IN
    /\ up[c] # << >> /\ st[p] = "live" /\ pv[c] /\ link[c] = "up"
    /\ m.m # "unlink"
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
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early, freed, gaveUp, cut>>
    /\ UNCHANGED edgeVars

(* A forced close whose target's page ended and has not come back: the   *)
(* parent stops waiting and reports the window closed; should the window  *)
(* reconnect while the asking page lives, it is told to close (Dooms).    *)
ForcedGiveUp(k) ==
    /\ forced[k] /\ phase[k] = "closing" /\ ~pv[target[k]] /\ OriginLives(k)
    /\ ~MutantForcedEndsWithPage
    /\ phase' = [phase EXCEPT ![k] = "done"]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED <<target, opage, forced, rs, fw, cl, got>>
    /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

-----------------------------------------------------------------------------
(* Release (peer.close() on a tree edge): the edge ends, no window closes. *)
(* The releasing side sends "unlink" before its goodbye; the child becomes *)
(* a root with its own subtree, its descendants stay bound to it.          *)

(* The parent stops counting c as its child (pv', got', rs', up',         *)
(* consent'): its call is rejected, and where the parent waits for c's     *)
(* answer to a request it counts as yes, as for a child whose page ended   *)
(* (R-T3), unless asNo. asNo: c's page lives and c may not have heard that *)
(* it was let go (released by the parent, or unreachable): its refusal may *)
(* be in flight, so it counts as no, as a decide timeout does.             *)
RECURSIVE Nos(_, _)
Nos(ks, i) ==
    IF i > MaxRequests THEN << >>
    ELSE (IF i \in ks THEN << Msg(i, "no") >> ELSE << >>) \o Nos(ks, i + 1)

LetGoOf(c, asNo) ==
    LET p == Par[c]
        waiting == IF asNo
                   THEN {k \in Req : rs[k][p] \in {"asked", "accepted"}
                                     /\ c \in fw[k][p] /\ got[k][c] # "yes"}
                   ELSE {}
        rs1 == [k \in Req |->
                  IF k \in waiting THEN [rs[k] EXCEPT ![p] = "no"] ELSE rs[k]]
        up0 == [up EXCEPT ![c] = << >>]
        up1 == IF p \in NonRoot
               THEN [up0 EXCEPT ![p] = @ \o Nos(waiting, 1)] ELSE up0
    IN
    /\ pv' = [pv EXCEPT ![c] = FALSE]
    /\ got' = [k \in Req |->
                 IF k \in waiting THEN [got[k] EXCEPT ![c] = "no"] ELSE got[k]]
    /\ AnswerYes(p, rs1, pv', got', up1)
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ cut' = [cut EXCEPT ![c] = TRUE]

(* Requests on c end as "released". *)
Unbind(c, asNo) ==
    /\ LetGoOf(c, asNo)
    /\ phase' = [k \in Req |->
                   IF target[k] = c /\ phase[k] \in {"asking", "closing"}
                   THEN "released" ELSE phase[k]]

(* Also while the child is between pages (its page ended, its next one   *)
(* not connected yet): the page that released it remembers, and tells     *)
(* the next page (Readopt) or the session when it is back (Reconnect).    *)
ParentRelease(c) ==
    /\ c \in Releasers /\ st[Par[c]] = "live"
    /\ \/ pv[c]
       \/ ~pv[c] /\ ~cut[c] /\ st[c] # "unborn" /\ ep[c] = page[Par[c]]
    /\ Unbind(c, TRUE)
    /\ down' = [down EXCEPT ![c] = Append(@, Msg(0, "unlink"))]
    /\ rel' = [rel EXCEPT ![c] = page[Par[c]] + 1]
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note>>
    /\ UNCHANGED <<target, opage, forced, fw, cl>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early, freed, gaveUp>>
    /\ UNCHANGED <<link, drops>>

(* c may still connect to the parent's current page: it waits for it      *)
(* (across its own reload too), or its session to that page is up or down. *)
CanReturn(c) ==
    /\ st[c] \in {"live", "reloading"}
    /\ \/ cv[c] = "waiting"
       \/ cv[c] = "up" /\ ep[c] = page[Par[c]]

(* The page that released c forgets it once c cannot come back to it. In   *)
(* the shell the release is kept for twice c's adopt timeout and a margin: *)
(* a next page later than one adopt timeout does not take the edge over,   *)
(* and a page that took it waits one adopt timeout at most.                *)
ForgetRelease(c) ==
    /\ RelLives(c) /\ ~CanReturn(c)
    /\ rel' = [rel EXCEPT ![c] = 0]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, down, up, cd>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars /\ UNCHANGED <<link, drops>>

(* The child becomes a root: it lets go of its parts in requests and of   *)
(* its parent.                                                             *)
Freed(c) ==
    /\ cv' = [cv EXCEPT ![c] = "none"]
    /\ note' = [note EXCEPT ![c] = "none"]
    /\ LetGo(c, {k \in Req : rs[k][c] \in Active}, << >>)

ChildRelease(c) ==
    /\ c \in Releasers /\ cv[c] = "up" /\ st[c] = "live"
    /\ Freed(c)
    /\ freed' = [freed EXCEPT ![c] = TRUE]
    /\ up' = [up EXCEPT ![c] = Append(@, Msg(0, "unlink"))]
    \* A refusal leaves with the edge: c is no longer in any closing set.
    /\ refusing' = [k \in Req |-> refusing[k] \ {c}]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED <<closedBy, cause, consent, skipped, early, gaveUp, cut>>
    /\ UNCHANGED edgeVars

DeliverUnlink(c) ==
    /\ down[c] # << >> /\ Head(down[c]).m = "unlink"
    /\ st[c] = "live" /\ cv[c] = "up" /\ link[c] = "up"
    /\ freed' = [freed EXCEPT ![c] = TRUE]
    /\ IF MutantReleaseIgnored
       THEN /\ down' = [down EXCEPT ![c] = Tail(@)]
            /\ UNCHANGED <<cv, note, rs, fw, got>>
       ELSE Freed(c)
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, up, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED <<closedBy, cause, consent, skipped, refusing, early, gaveUp, cut>>
    /\ UNCHANGED edgeVars

(* After a drop: the child lets go of every part its parent no longer has. *)
DeliverSync(c) ==
    LET m == Head(down[c]) IN
    /\ down[c] # << >> /\ m.m = "sync"
    /\ st[c] = "live" /\ cv[c] = "up" /\ link[c] = "up"
    /\ LetGo(c, {k \in Req : rs[k][c] \in Active /\ k \notin m.ks}, Tail(down[c]))
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, up, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED ghostVars /\ UNCHANGED edgeVars

DeliverUnlinkUp(c) ==
    /\ up[c] # << >> /\ Head(up[c]).m = "unlink"
    /\ st[Par[c]] = "live" /\ pv[c] /\ link[c] = "up"
    \* c is a root already: where it was asked, it counts as yes.
    /\ Unbind(c, FALSE)
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note, down>>
    /\ UNCHANGED <<target, opage, forced, fw, cl>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early, freed, gaveUp>>
    /\ UNCHANGED edgeVars

-----------------------------------------------------------------------------
(* Session drops (E4). Neither side reads a drop as a page end.            *)

Drop(c) ==
    /\ drops < MaxDrops /\ SessionUp(c)
    /\ drops' = drops + 1 /\ link' = [link EXCEPT ![c] = "down"]
    /\ UNCHANGED rel
    /\ down' = [down EXCEPT ![c] = << >>] /\ up' = [up EXCEPT ![c] = << >>]
    /\ cd' = [cd EXCEPT ![c] = IF @ = "pending" THEN "settled" ELSE @]
    /\ cv' = IF MutantDropIsEnd /\ c \in Bound
             THEN [cv EXCEPT ![c] = "lost"] ELSE cv
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, note>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

(* The session comes back between the same two pages. A parent that has  *)
(* let the child go says so (after a forced close that follows the window, *)
(* T11); otherwise it re-sends its state and the child its answers.        *)
Reconnect(c) ==
    LET p == Par[c] IN
    /\ link[c] = "down" /\ cv[c] = "up" /\ st[c] = "live" /\ st[p] = "live"
    /\ ep[c] = page[p] /\ ec[c] = page[c]
    /\ link' = [link EXCEPT ![c] = "up"]
    /\ down' = [down EXCEPT ![c] =
                  IF pv[c] THEN Resync(p, c)
                  ELSE IF MutantReleaseUnsaid THEN Doomed(c, 1)
                  ELSE Doomed(c, 1) \o << Msg(0, "unlink") >>]
    /\ up' = [up EXCEPT ![c] = Answers(c, 1)]
    /\ UNCHANGED <<st, page, reloads, cv, ep, pv, ec, note, cd, drops, rel>>
    /\ UNCHANGED reqVars /\ UNCHANGED ghostVars

(* The session stayed down past the child's timer: it concludes as if its *)
(* parent's page had ended for good (a bound child closes, an unbound one *)
(* is a root).                                                             *)
ChildGiveUp(c) ==
    /\ ~MutantNoGiveUp
    /\ link[c] = "down" /\ cv[c] = "up" /\ st[c] = "live"
    /\ cv' = [cv EXCEPT ![c] = IF c \in Bound THEN "lost" ELSE "none"]
    /\ note' = [note EXCEPT ![c] = "none"]
    /\ LetGo(c, {k \in Req : rs[k][c] \in Active}, << >>)
    /\ gaveUp' = [gaveUp EXCEPT ![c] = TRUE]
    /\ UNCHANGED <<st, page, reloads, ep, pv, ec, up, cd>>
    /\ UNCHANGED <<phase, target, opage, forced, cl>>
    /\ UNCHANGED <<closedBy, cause, consent, skipped, refusing, early, freed, cut>>
    /\ UNCHANGED edgeVars

(* The session stayed down past the parent's timer: the child is no     *)
(* longer its child. Unlike a child whose page ended, a child that cannot  *)
(* be reached may have refused: where the parent waits for its answer, it  *)
(* counts as no (as a decide timeout does). A request on the child that is *)
(* not forced ends without closing it; a forced one is ForcedGiveUp's.     *)
ParentGiveUp(c) ==
    /\ ~MutantNoGiveUp
    /\ link[c] = "down" /\ pv[c]
    /\ LetGoOf(c, TRUE)
    /\ phase' = [k \in Req |->
                   IF target[k] = c /\ phase[k] \in {"asking", "closing"}
                      /\ ~forced[k]
                   THEN "aborted" ELSE phase[k]]
    /\ UNCHANGED <<st, page, reloads, cv, ep, ec, note, down>>
    /\ UNCHANGED <<target, opage, forced, fw, cl>>
    /\ UNCHANGED <<closedBy, cause, skipped, refusing, early, freed, gaveUp>>
    /\ UNCHANGED edgeVars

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
    \/ \E c \in NonRoot : ParentRelease(c) \/ ChildRelease(c) \/ ForgetRelease(c)
                          \/ DeliverUnlink(c) \/ DeliverUnlinkUp(c)
                          \/ DeliverSync(c)
                          \/ Drop(c) \/ Reconnect(c)
                          \/ ChildGiveUp(c) \/ ParentGiveUp(c)

(* The protocol's own steps are weakly fair; the user's are not (a user  *)
(* need never open, call, ask, reload, close or release). A window's     *)
(* answer to a close request is fair: onCloseRequest answers, or its     *)
(* timeout does. Drops and reconnects are not fair: a session may stay    *)
(* down; the give-up timers are.                                           *)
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
    /\ \A c \in NonRoot :
         /\ WF_vars(DeliverUnlink(c)) /\ WF_vars(DeliverUnlinkUp(c))
         /\ WF_vars(DeliverSync(c))
         /\ WF_vars(ChildGiveUp(c)) /\ WF_vars(ParentGiveUp(c))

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
(* it told to close has closed, or that it let go of: released after the  *)
(* close was sent, or gave up on after a session drop (that child closes   *)
(* after it, told by the close or by the end of the page, E2).             *)
LeavesFirst == ~early

(* P5. Every bound descendant of a window that ended for good closes,     *)
(* unless it released itself first (a root from then on).                *)
CascadeCloses ==
    \A c \in NonRoot \cap Bound :
        [](st[Par[c]] = "gone" /\ st[c] # "unborn"
             => <>(st[c] = "gone" \/ freed[c]))

(* P6. No call is left pending, cascade or not. *)
CallsSettle ==
    \A c \in NonRoot : [](cd[c] = "pending" => <>(cd[c] = "settled"))

(* P7. Every close request ends: aborted, done, dead with its page, or   *)
(* released with its edge.                                               *)
RequestCompletes ==
    \A k \in Req :
        [](phase[k] \in {"asking", "closing"}
             => <>(phase[k] \in {"aborted", "done", "dead", "released"}))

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
(* the page that forced it ends first, the edge is released first (by    *)
(* either side), or the window could not be reached and gave up on its   *)
(* parent (E4).                                                          *)
ForcedCloseCloses ==
    \A k \in Req :
        [](forced[k] /\ phase[k] \in {"closing", "done"}
             => <>(target[k] # "-"
                   /\ (st[target[k]] = "gone" \/ ~OriginLives(k)
                       \/ phase[k] = "released" \/ freed[target[k]]
                       \/ gaveUp[target[k]])))

(* P11. A released child is never lost by its former parent: neither that *)
(* page's end, nor its reload, nor a cascade above it closes the child.  *)
(* Before it has read the release, it is not lost while the page that    *)
(* released it lives, unless it gave up on a session that stayed down.   *)
ReleaseRespected ==
    \A c \in NonRoot :
        /\ freed[c] => cv[c] # "lost"
        /\ RelLives(c) /\ ~gaveUp[c] => cv[c] # "lost"

(* P14. A release by a page that lives on reaches the child: it reads it  *)
(* (across its own reloads and session drops), or gives up on a session   *)
(* that stayed down, or is a root or closed for another reason.           *)
ReleaseReaches ==
    \A c \in NonRoot :
        [](RelLives(c) /\ st[c] = "live"
             => <>(freed[c] \/ gaveUp[c] \/ cv[c] = "none" \/ st[c] # "live"
                   \/ ~RelLives(c)))

(* P12. A session drop is not a page end: a bound child is lost only when *)
(* its parent's page ended, or when it gave up on a parent it could not   *)
(* reach for the length of its timer.                                    *)
NoCloseWhileReachable ==
    \A c \in NonRoot :
        cv[c] = "lost"
          => st[Par[c]] # "live" \/ ep[c] # page[Par[c]] \/ gaveUp[c]

(* P13. No edge stays half-ended: after a drop the session comes back, or *)
(* both sides let the edge go (the child closed or a root, the parent's   *)
(* children without it).                                                  *)
EdgeConverges ==
    \A c \in NonRoot :
        [](link[c] = "down"
             => <>(link[c] = "up"
                   \/ (~pv[c] /\ ~(cv[c] = "up" /\ st[c] = "live"))))

=============================================================================
