/**
 * Vocabulary of the window-tree state machine of one window (#73). Every
 * name maps to `packages/iwpc/spec/tree/WindowTree.tla`; the table in
 * `src/core/tree/README.md` pairs each TLA+ action with its event.
 *
 * The tree runs above the per-edge peers: each parent-child edge is one
 * iwpc session (`step`, verified by `Iwpc.tla`), and the tree's messages
 * travel on it as `$/tree` notifications. `treeStep` never performs I/O;
 * the shell turns peer state changes, `$/tree` messages, user calls and
 * timers into {@link TreeEvent}s and executes the {@link TreeEffect}s.
 */

/** Shell-assigned key of one child edge (one child window). */
export type ChildKey = string;

/** Id of a close request, chosen by the window that asks (unique per page). */
export type RequestId = string;

/** What a parent page's reload does to a child (T2). */
export type ReloadPolicy = 'close' | 'keep';

/** A tree message on an edge (`$/tree` params). */
export type TreeMessage =
  /** Phase 1: is the receiver's closing set willing to close? */
  | { readonly op: 'ask'; readonly req: RequestId }
  /** Phase 2: close the receiver's closing set, leaves first. */
  | { readonly op: 'close'; readonly req: RequestId; readonly forced: boolean }
  /** The request was refused or its asking page ended: let go. */
  | { readonly op: 'release'; readonly req: RequestId }
  /** Up: the sender and every child it asked agree. */
  | { readonly op: 'yes'; readonly req: RequestId }
  /** Up: the sender, or one below it, refuses. */
  | { readonly op: 'no'; readonly req: RequestId }
  /** Up: the sender closed for the request (its last message). */
  | { readonly op: 'closed'; readonly req: RequestId }
  /**
   * Either way: the sender ends the edge (`peer.close()`, an explicit
   * `dispose()`); the child becomes a root. Sent before `$/bye`.
   */
  | { readonly op: 'unlink' }
  /**
   * Down, first after a session to the same page came back: the requests
   * the parent still has on the child; the child lets go of any other part.
   */
  | { readonly op: 'sync'; readonly reqs: readonly RequestId[] };

/** A tree message that names a request. */
export type RequestMessage = Extract<TreeMessage, { readonly req: RequestId }>;

/**
 * The child side of this window's edge to its parent (model `cv`).
 * `none`: not connected (a root, or an unbound window orphaned);
 * `up`: connected; `waiting`: the parent's page ended and (policy `keep`)
 * this window waits for the same tab; `lost`: bound to a parent that is
 * gone, so this window must close.
 */
export type ParentStatus = 'none' | 'up' | 'waiting' | 'lost';

export type ParentLink = {
  readonly status: ParentStatus;
  readonly bound: boolean;
  readonly policy: ReloadPolicy;
  /**
   * The session to the parent's page is up (model `link`). A session that
   * drops is not the end of the page (E4): the edge stays, a give-up timer
   * runs until the session comes back.
   */
  readonly reachable?: boolean;
};

/** The parent side of an edge to a child (model `pv`). */
export type ChildLink = {
  readonly linked: boolean;
  readonly bound: boolean;
  /** The session to the child's page is up (model `link`). */
  readonly reachable?: boolean;
  /** This window let go of the child while its page lived (model `cut`). */
  readonly cut?: boolean;
  /**
   * This page released the child (model `rel`): its next page, or the
   * session when it is back, is told so, not taken back (T13).
   */
  readonly released?: boolean;
};

/** This window's part in a request its parent passed down (model `rs`). */
export type PartState = 'asked' | 'accepted' | 'yes' | 'no' | 'closing';

export type Part = {
  readonly state: PartState;
  /** Set once closing: the close was forced (the whole bound subtree). */
  readonly forced: boolean;
  /** Children the ask went to (model `fw`). */
  readonly asked: readonly ChildKey[];
  /** Children the close went to (model `cl`). */
  readonly closeTo: readonly ChildKey[];
  /** Answers read from those children (model `got`). */
  readonly answers: Readonly<Record<ChildKey, 'yes' | 'no'>>;
};

/** A request this window made of one of its children (model `phase`). */
export type OwnRequest = {
  readonly target: ChildKey;
  readonly forced: boolean;
  readonly phase: 'asking' | 'closing' | 'done';
};

export type TreeState = {
  readonly parent: ParentLink | null;
  readonly children: Readonly<Record<ChildKey, ChildLink>>;
  readonly parts: Readonly<Record<RequestId, Part>>;
  /**
   * Requests this window made that are not settled, and forced ones that
   * are (a forced close keeps its target doomed while this page lives, T11).
   */
  readonly own: Readonly<Record<RequestId, OwnRequest>>;
  /** This window must close: through the binding, or for these requests. */
  readonly closing: {
    readonly cascade: boolean;
    readonly report: readonly RequestId[];
  };
};

/**
 * Why a close request ended without closing: refused; the target's page
 * reloaded or ended; the edge was released; the target could not be
 * reached for the give-up time.
 */
export type CloseFailure =
  | 'refused'
  | 'reloaded'
  | 'gone'
  | 'released'
  | 'unreachable';

export type CloseResult =
  | { readonly closed: true }
  | { readonly closed: false; readonly reason: CloseFailure };

export type TreeTimer =
  /** Policy `keep`: the parent's tab did not come back in time. */
  | { readonly kind: 'adopt' }
  /** A forced close's target did not come back in time. */
  | { readonly kind: 'forcedGiveUp'; readonly req: RequestId }
  /** The session to the parent's live page stayed down too long. */
  | { readonly kind: 'parentGiveUp' }
  /** The session to a child's live page stayed down too long. */
  | { readonly kind: 'childGiveUp'; readonly child: ChildKey };

/** What the shell learned about the parent's page when it noticed its end. */
export type Goodbye = 'gone' | 'ending' | 'none';

export type TreeEvent =
  /** This window connected to its parent's current page (Open, Readopt). */
  | {
      readonly type: 'parentLinked';
      readonly bound: boolean;
      readonly policy: ReloadPolicy;
    }
  /** This window noticed its parent's page ended (ChildDetect). */
  | { readonly type: 'parentEnded'; readonly goodbye: Goodbye }
  /** A child connected, new or after a reload (Open, Readopt). */
  | {
      readonly type: 'childLinked';
      readonly child: ChildKey;
      readonly bound: boolean;
    }
  /** This window noticed a child's page ended (ParentDetect). */
  | { readonly type: 'childEnded'; readonly child: ChildKey }
  /** A tree message arrived on an edge that is up. */
  | {
      readonly type: 'received';
      readonly from: 'parent';
      readonly message: TreeMessage;
    }
  | {
      readonly type: 'received';
      readonly from: 'child';
      readonly child: ChildKey;
      readonly message: TreeMessage;
    }
  /** The user asks a child's closing set to close (Request). */
  | {
      readonly type: 'request';
      readonly req: RequestId;
      readonly child: ChildKey;
      readonly forced: boolean;
    }
  /** This window's own answer: `onCloseRequest`, or its timeout (Decide). */
  | { readonly type: 'decide'; readonly req: RequestId; readonly yes: boolean }
  /** This window ends its edge to its parent (ChildRelease). */
  | { readonly type: 'releaseParent' }
  /** This window ends its edge to a child (ParentRelease). */
  | { readonly type: 'releaseChild'; readonly child: ChildKey }
  /** The session to the parent's page dropped or came back (Drop, Reconnect). */
  | { readonly type: 'parentSession'; readonly up: boolean }
  /** The session to a child's page dropped or came back (Drop, Reconnect). */
  | {
      readonly type: 'childSession';
      readonly child: ChildKey;
      readonly up: boolean;
    }
  | { readonly type: 'timer'; readonly timer: TreeTimer }
  /**
   * The peer to a child this window is not linked to is gone: nothing of
   * the child is kept (ForgetRelease, for a released child).
   */
  | { readonly type: 'childForgotten'; readonly child: ChildKey };

export type TreeEffect =
  | {
      readonly type: 'send';
      readonly to: 'parent';
      readonly message: TreeMessage;
    }
  | {
      readonly type: 'send';
      readonly to: 'child';
      readonly child: ChildKey;
      readonly message: TreeMessage;
    }
  /** Run `onCloseRequest` and guards; feed `decide` (no on timeout). */
  | { readonly type: 'askUser'; readonly req: RequestId }
  /** Stop asking the user about `req` (released or closing). */
  | { readonly type: 'cancelAsk'; readonly req: RequestId }
  /**
   * Close this window (Cascade, CloseLeaf): post `closed` for `report` to
   * the parent if set, then end the page.
   */
  | { readonly type: 'closeSelf'; readonly report: RequestId | null }
  /**
   * The child is no longer this window's child (it reported `closed`, it or
   * this window released the edge, or it could not be reached): end its
   * peer (its calls are rejected).
   */
  | {
      readonly type: 'dropChild';
      readonly child: ChildKey;
      /** It reported `closed`; else its page may live (released, unreachable). */
      readonly closed: boolean;
    }
  /** This window is a root now (released): end the peer to the parent. */
  | { readonly type: 'dropParent' }
  | {
      readonly type: 'settle';
      readonly req: RequestId;
      readonly result: CloseResult;
    }
  | { readonly type: 'armTimer'; readonly timer: TreeTimer }
  | { readonly type: 'clearTimer'; readonly timer: TreeTimer };

export type TreeStepResult = readonly [TreeState, readonly TreeEffect[]];
