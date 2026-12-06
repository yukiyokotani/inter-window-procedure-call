# `src/core/tree`: the window tree's state machine

`treeStep(state, event)` is the window tree of one window (#73): its edge
to its parent, its edges to its children, the close requests it takes
part in and the ones it made. It is pure; the shell feeds it events and
runs its effects. The rules are T1–T12 in `docs/DESIGN.md` ("Window
tree"); the model is `spec/tree/WindowTree.tla`, and the table pairing
each action with its event is in `spec/README.md` ("The code against the
tree model").

Each edge is one iwpc session (`src/core/step.ts`, verified by
`Iwpc.tla`); tree messages travel on it as `$/tree` notifications
(`treeSend` in, `deliverTree` out of the peer's `step`).

`model/` explores `treeStep` against the model: every config's distinct
states and depth equal TLC's, every property holds, and every mutant is
caught (`model/conformance.test.ts`).

## What the shell must guarantee

The model's result holds for the running system only while the shell
keeps these. They are what the model assumes of the environment.

1. **Edges follow the session.** `parentLinked` / `childLinked` when the
   edge's peer connects to the other side's current page; `parentEnded` /
   `childEnded` when it notices that page's end (E2), once per page.
2. **Messages follow the session.** `received` only for a `deliverTree`
   from the edge's current session, in order (E1); `send` effects go out
   as `treeSend` on that session and are dropped when it is down.
3. **Closing is the last word.** `closeSelf` with a report posts `closed`
   for it to the parent, then ends the page before anything else is read
   or sent; without a report (the binding) it just ends the page. A window
   that cannot close itself (an iframe) is removed by its parent.
4. **The next page resumes the edge.** A page keeps its `ParentLink` (in
   `sessionStorage`) so that a reload starts from `resumedTreeState`. A
   page restored from the back/forward cache counts as that next page: the
   session its own freeze ended is not `parentEnded`, and on `pageshow` the
   edge restarts from `resumedTreeState`.
5. **The goodbye is honest.** `gone` only when the window is known to end
   for good (`closeWindow()`, `dispose()`); `pagehide` cannot tell a
   reload from a close and says `ending`.
6. **Timers.** The adopt timer is long enough that a live parent answers
   a reconnecting child first (R19); the give-up timer bounds a forced
   close whose target does not come back.
7. **Held windows open nothing.** `open()` / `attach()` reject with
   `IwpcClosingError` while `isHeld(state)` (T4).
8. **Request ids are unique across windows** (prefix them with the
   window's id) and are not array-index strings: `own` and `parts` keep
   the order requests arrived in, which the rejoin order relies on.
9. **A child that reported `closed` is dropped:** `dropChild` disposes its
   peer, rejecting calls to it (CallsSettle).

### Where the shell keeps them

The shell is `src/tree/shell.ts` (one `TreeShell` per `createIwpc`), fed by
`src/peer.ts` (`PeerHandle.tree`: a peer's sessions and the `$/tree`
messages on the current one) and `src/iwpc.ts`. Each obligation is marked
`Obligation <n>` in the code, and `src/tree/shell.test.ts` has one
`describe` per obligation.

| #   | Where                                                                                                                                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `addChild` / `setParent`: `childLinked` when a child's session comes up, `parentLinked` when the parent's `link` arrives on it; `childEnded` / `parentEnded` once per session, whether the session ends or the peer closes first. A page's end is also noticed by its Web Lock (`src/tree/lock.ts`): the session ends, as a heartbeat timeout ends it. |
| 2   | `PeerShell.#noticeSession` and `deliverTree` (`peer.ts`): a session change is reported before any message on it; `treeSend` is dropped while no session is up.                                                                                                                                                                                         |
| 3   | `#closeSelf` sets `#ending`; `#fire` runs no further event and ends the page (`endPage`: dispose saying `gone`, then `window.close()`). The parent removes an `iframe` or closes a popup on `dropChild`.                                                                                                                                               |
| 4   | `writeParent` after every step; `resumedTreeState` in the constructor.                                                                                                                                                                                                                                                                                 |
| 5   | `goodbye(gone)` before the peers close: `true` from `dispose()` and `closeWindow()`, `false` from `pagehide`. A parent window seen closed (`watchClosed`) also counts as `gone`.                                                                                                                                                                       |
| 6   | `#armTimer`: adopt uses the `adoptTimeout` the parent sent; give-up uses the child's. A window known closed settles a forced close (and ends a wait) at once.                                                                                                                                                                                          |
| 7   | `refuseWhileHeld` in `open()`, `attach()` and `adopt()` (`iwpc.ts`).                                                                                                                                                                                                                                                                                   |
| 8   | `requestId(windowId, n)`.                                                                                                                                                                                                                                                                                                                              |
| 9   | `#dropChild`: `handle.gone('windowClosed')`, which rejects the peer's calls.                                                                                                                                                                                                                                                                           |
