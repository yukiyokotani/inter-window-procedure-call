import type { ContractDefinition } from '../contract';
/**
 * The window tree's shell (#73): one per `createIwpc` instance. It owns the
 * window's `TreeState` (`src/core/tree`), turns the sessions of its peers
 * and their `$/tree` messages into `treeStep` events, and runs the effects.
 * What it must guarantee for `WindowTree.tla`'s result to hold is listed in
 * `src/core/tree/README.md`; each obligation is marked `Obligation <n>`
 * here and has a test in `shell.test.ts`.
 */
import {
  initialTreeState,
  isHeld,
  resumedTreeState,
  treeStep
} from '../core/tree/step';
import type {
  ChildKey,
  CloseResult as CoreResult,
  ParentLink,
  RequestId,
  TreeEffect,
  TreeEvent,
  TreeMessage,
  TreeState,
  TreeTimer
} from '../core/tree/types';
import { IwpcDisposedError, IwpcHandshakeError } from '../errors';
import { checkDuration } from '../peer';
import type { Peer, PeerHandle, PeerTreeApi, TreeLink } from '../peer';
import { createEpoch } from '../wire';
import type { JsonRpcParams } from '../wire';
import { PageLock, WindowLock, pageLockName, watchPageLock } from './lock';
import type {
  ChildInfo,
  CloseGuard,
  CloseResult,
  CloseWindowOptions,
  Lifetime,
  ParentReloadPolicy,
  WindowId,
  WindowNode
} from './types';

export const DEFAULT_CLOSE_REQUEST_TIMEOUT = 10_000;
export const DEFAULT_ADOPT_TIMEOUT = 10_000;
const DEFAULT_TREE_TIMEOUT = 2_000;
const STORAGE = 'iwpc:tree:';

/** A child this page opened with `onParentReload: 'keep'`, kept across its reload. */
export interface KeptChild {
  readonly windowId: WindowId;
  readonly lifetime: Lifetime;
  readonly adoptTimeout: number;
  /** The URL it was opened with (so the new page can tell what it is). */
  readonly url: string;
  readonly origin: string;
  /** `noopener` children: the channel and connection id to listen on again. */
  readonly channel?: string | undefined;
  readonly connectionId?: string | undefined;
}

export interface TreeShellConfig {
  readonly host: Window;
  readonly onCloseRequest?: CloseGuard | undefined;
  readonly closeRequestTimeout?: number | undefined;
  /** Obligation 3: end this page (dispose the instance, saying "gone"), then close the window. */
  readonly endPage: () => void;
  /** Policy `keep`: connect to the parent's new page again. */
  readonly reconnectParent: () => void;
  /** The session to the parent dropped while its page may live (E4). */
  readonly parentHung?: (() => void) | undefined;
}

export interface ChildEdgeOptions {
  readonly lifetime: Lifetime;
  readonly policy: ParentReloadPolicy;
  readonly adoptTimeout: number;
  /**
   * Closes the child's window from here (`ref.close()`, or removing its
   * `iframe`), when this page has a reference to it.
   */
  readonly discard?: (() => void) | undefined;
  /** For a `keep` child: how to find it again after this page reloads. */
  readonly keep?:
    | Omit<KeptChild, 'windowId' | 'lifetime' | 'adoptTimeout'>
    | undefined;
}

interface ChildEdge {
  readonly key: ChildKey;
  readonly handle: PeerHandle<ContractDefinition>;
  readonly options: ChildEdgeOptions;
  windowId: WindowId | undefined;
  /** Its session is up and it said hello. */
  ready: boolean;
  readonly hello: () => void;
  /** Stops waiting for the child page's Web Lock (layer 2). */
  stopLock: () => void;
  /** The child's page, as its `hello` named it (E4: the same page or not). */
  page: string | undefined;
  /** Its session dropped while its page may live (E4); `hello` decides. */
  hung: boolean;
  /** The goodbye the child's page left on its session. */
  note: 'none' | 'gone' | 'ending';
  /** The edge was released: no longer a tree edge. */
  released: boolean;
  /** A session of the peer is up (whatever page it reaches). */
  sessionUp: boolean;
  /**
   * Released while no session was up: the peer stays until the next
   * session carries `unlink` (at most the child's adopt timeout), T13.
   */
  linger: ReturnType<typeof setTimeout> | undefined;
  /** `closeMe` ids handled on this edge (a re-sent one is not run twice). */
  readonly closeMes: Map<string, CloseMeEntry>;
}

interface CloseMeEntry {
  readonly result: Promise<CloseResult>;
  settled: boolean;
}

interface ParentEdge {
  readonly handle: PeerHandle<ContractDefinition>;
  /** The goodbye the parent's page left on this session (model `note`). */
  note: 'none' | 'gone' | 'ending';
  /** Its current session carried a `link` (model: the edge is up). */
  up: boolean;
  /** The session dropped while the parent's page may live (E4). */
  hung: boolean;
  /** The give-up timer ran out (the edge ends as unreachable, not released). */
  gaveUp: boolean;
  /** The parent's page, as its `link` named it. */
  page: string | undefined;
  readonly linked: () => void;
  /** Stops waiting for the parent page's Web Lock (layer 2). */
  stopLock: () => void;
}

/** At most this many `closeMe` ids are remembered per edge. */
/** A promise this shell owes its caller. */
interface Pending<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

const CLOSE_ME_MEMORY = 64;

/** What a `ParentLink` persisted for the next page carries besides the link. */
interface StoredParent {
  readonly link: ParentLink;
  readonly adoptTimeout: number;
  readonly path: readonly WindowId[];
}

/** Extra fields a request carries on the wire, outside the model's message. */
interface RequestExtras {
  readonly from: readonly WindowId[];
  readonly timeout?: number | undefined;
  /**
   * When the asking window issued it (`Date.now()`): each window's answer
   * time runs from then, so a request held up by a dropped session does
   * not get its full time again.
   */
  readonly issued?: number | undefined;
}

type Wire =
  | (TreeMessage & {
      readonly from?: readonly WindowId[];
      readonly timeout?: number;
      readonly issued?: number;
      readonly by?: readonly WindowId[];
    })
  | {
      readonly op: 'link';
      readonly bound: boolean;
      readonly policy: ParentReloadPolicy;
      readonly adoptTimeout: number;
      readonly path: readonly WindowId[];
      /** The parent page's Web Lock, when it holds one. */
      readonly lock?: string | undefined;
      readonly page?: string;
    }
  | {
      readonly op: 'hello';
      readonly windowId: WindowId;
      /** The child page's Web Lock, when it holds one. */
      readonly lock?: string | undefined;
      readonly page?: string;
    }
  | { readonly op: 'bye'; readonly gone: boolean }
  | { readonly op: 'path'; readonly path: readonly WindowId[] }
  | { readonly op: 'query'; readonly id: string; readonly timeout: number }
  | { readonly op: 'reply'; readonly id: string; readonly node: WindowNode }
  | {
      readonly op: 'closeMe';
      readonly id: string;
      readonly force: boolean;
      readonly timeout?: number;
    }
  | {
      readonly op: 'closeMeResult';
      readonly id: string;
      readonly result: CloseResult;
    };

export class TreeShell {
  readonly #config: TreeShellConfig;
  /** This window's own area of the tab's `sessionStorage` (finding 1). */
  readonly #store: Store;
  /** This page's identity, shared with the page's other instances. */
  readonly #identity: PageIdentity;
  #windowId: WindowId;
  /**
   * This page, for the tree (E4): a session that comes back to the same
   * page is a reconnect, to another page a reload. A page restored from
   * the back/forward cache is the next page of its tab.
   */
  #page = createEpoch();
  #state: TreeState;
  /** Parent's path when linked (root first, without this window). */
  #parentPath: readonly WindowId[] = [];
  #adoptTimeout = DEFAULT_ADOPT_TIMEOUT;
  #parent: ParentEdge | undefined;
  readonly #children = new Map<ChildKey, ChildEdge>();
  #nextChild = 1;
  #nextRequest = 1;
  readonly #own = new Map<RequestId, Pending<CloseResult>>();
  readonly #extras = new Map<RequestId, RequestExtras>();
  /** Who refused a request this window is in (the path a `no` carried). */
  readonly #refusedBy = new Map<RequestId, readonly WindowId[]>();
  readonly #asks = new Map<RequestId, AbortController>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #guards = new Set<CloseGuard>();
  readonly #childListeners = new Set<
    (children: readonly ChildInfo[]) => void
  >();
  #childrenSnapshot: readonly ChildInfo[] = [];
  readonly #queries = new Map<string, Pending<WindowNode>>();
  /** This window's own `closeWindow()` asks of its parent, by id, re-sent after a drop. */
  readonly #closeMe = new Map<
    string,
    Pending<CloseResult> & { readonly wire: Wire }
  >();
  /** `Iwpc.closeWindow()` on a root: this window stands in for its own parent. */
  #virtual:
    | ({
        readonly req: RequestId;
        readonly prev: ParentLink | null;
      } & Pending<CloseResult>)
    | undefined;
  readonly #queue: TreeEvent[] = [];
  #running = false;
  /** Work asked for while a step ran (a peer's close after its release). */
  readonly #idle: (() => void)[] = [];
  #ending = false;
  #disposed = false;
  /** In the back/forward cache: this page's own sessions end, not its parent. */
  #frozen = false;
  /** The parent edge was up when this page froze. */
  #frozeLinked = false;
  /** This page's Web Lock: the other end of each edge waits for it. */
  readonly #lock: PageLock;

  constructor(config: TreeShellConfig) {
    this.#config = config;
    const identity = pageIdentity(config.host);
    this.#identity = identity;
    this.#store = identity.store;
    this.#windowId = identity.windowId;
    this.#lock = new PageLock(config.host);
    // Obligation 4: a page that was a child resumes the edge as its last
    // page left it (a reload); a new tab has nothing stored. Of the
    // instances of one page, the first one resumes it.
    const stored =
      identity.inherited && identity.parentOwner === undefined
        ? readParent(this.#store)
        : undefined;
    if (stored !== undefined) identity.parentOwner = this;
    if (!identity.confirmed) identity.waiters.add(this.#identified);
    if (stored === undefined) {
      this.#state = initialTreeState();
    } else {
      this.#parentPath = stored.path;
      this.#adoptTimeout = stored.adoptTimeout;
      const [state, effects] = resumedTreeState(stored.link);
      this.#state = state;
      this.#run(effects);
      // Bound to a parent that is gone: this page ends at once, once
      // `createIwpc` has returned (and it is known to be that window).
      if (this.#ending) this.#whenIdentified(() => this.#config.endPage());
    }
    for (const guard of config.onCloseRequest === undefined
      ? []
      : [config.onCloseRequest]) {
      this.#guards.add(guard);
    }
  }

  /** Work parked until the window lock answered (messages from the parent). */
  readonly #parked: (() => void)[] = [];

  #whenIdentified(work: () => void): void {
    if (this.#identity.confirmed) queueMicrotask(work);
    else this.#parked.push(work);
  }

  /**
   * The window lock answered. `kept` false: another live page shows this
   * window; this page is a copy, has a new id, and resumes no edge.
   */
  readonly #identified = (kept: boolean): void => {
    this.#identity.waiters.delete(this.#identified);
    if (this.#disposed) return;
    if (!kept) {
      this.#windowId = this.#identity.windowId;
      const parent = this.#state.parent;
      if (parent !== null && this.#parent?.up !== true) {
        this.#clearTimer({ kind: 'adopt' });
        this.#clearTimer({ kind: 'parentGiveUp' });
        this.#ending = false;
        this.#state = { ...this.#state, parent: null };
        this.#parentPath = [];
      }
      this.#afterStep();
    }
    for (const work of this.#parked.splice(0)) work();
  };

  // -------------------------------------------------------------------------
  // What `Iwpc` exposes

  get windowId(): WindowId {
    return this.#windowId;
  }

  get path(): readonly WindowId[] {
    const status = this.#state.parent?.status ?? 'none';
    return status === 'none'
      ? [this.#windowId]
      : [...this.#parentPath, this.#windowId];
  }

  get children(): readonly ChildInfo[] {
    return this.#childrenSnapshot;
  }

  /** T4: a window taking part in a close request opens nothing. */
  get held(): boolean {
    return isHeld(this.#state);
  }

  onChildrenChange(
    listener: (children: readonly ChildInfo[]) => void
  ): () => void {
    const entry = (children: readonly ChildInfo[]): void => listener(children);
    this.#childListeners.add(entry);
    return () => {
      this.#childListeners.delete(entry);
    };
  }

  addCloseGuard(guard: CloseGuard): () => void {
    const entry: CloseGuard = (request) => guard(request);
    this.#guards.add(entry);
    return () => {
      this.#guards.delete(entry);
    };
  }

  /** The subtree below this window, asking each child (answers within `timeout`). */
  async tree(
    options: { timeout?: number | undefined } = {}
  ): Promise<WindowNode> {
    checkDuration(options.timeout, 'timeout');
    const timeout = options.timeout ?? DEFAULT_TREE_TIMEOUT;
    const children = await Promise.all(
      [...this.#children.values()]
        .filter((edge) => !edge.released)
        .map((edge) => this.#queryChild(edge, timeout))
    );
    const parent = this.#state.parent;
    return {
      windowId: this.#windowId,
      lifetime:
        parent === null || parent.status === 'none'
          ? 'root'
          : parent.bound
            ? 'bound'
            : 'detached',
      state: 'connected',
      children
    };
  }

  /**
   * Close this window: its parent asks (or forces) the close of this
   * window's closing set, as `peer.closeWindow()` would. A window with no
   * parent asks its own closing set, standing in for its parent.
   */
  closeWindow(options: CloseWindowOptions = {}): Promise<CloseResult> {
    try {
      checkDuration(options.timeout, 'timeout');
    } catch (error) {
      return Promise.reject(error);
    }
    const parent = this.#state.parent;
    if (parent?.status === 'up' && this.#parent !== undefined) {
      const id = createEpoch();
      const wire: Wire = {
        op: 'closeMe',
        id,
        force: options.force === true,
        ...(options.timeout === undefined ? {} : { timeout: options.timeout })
      };
      return new Promise((resolve, reject) => {
        this.#closeMe.set(id, { resolve, reject, wire });
        // While the session is down it goes out when the same page is back.
        if (this.#parent?.hung !== true)
          this.#send(this.#parent?.handle.tree, wire);
      });
    }
    if (parent !== null && parent.status !== 'none') {
      // Waiting for the parent's page, or closing anyway.
      return Promise.resolve({ closed: false, reason: 'gone' });
    }
    if (this.#virtual !== undefined || this.#ending) {
      return Promise.resolve({ closed: false, reason: 'gone' });
    }
    const req = this.#requestId();
    return new Promise((resolve, reject) => {
      this.#virtual = { req, prev: parent, resolve, reject };
      this.#state = {
        ...this.#state,
        parent: { status: 'up', bound: false, policy: 'close' }
      };
      this.#extras.set(req, {
        from: this.path,
        issued: Date.now(),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout })
      });
      this.#fire({
        type: 'received',
        from: 'parent',
        message:
          options.force === true
            ? { op: 'close', req, forced: true }
            : { op: 'ask', req }
      });
    });
  }

  // -------------------------------------------------------------------------
  // Edges, as `Iwpc` makes them

  /** Parent side: a peer for a window this page opened or attached. */
  addChild(
    handle: PeerHandle<ContractDefinition>,
    options: ChildEdgeOptions
  ): { readonly api: PeerTreeApi; readonly hello: Promise<void> } {
    const key = `c${this.#nextChild++}`;
    const hello = settler();
    const edge: ChildEdge = {
      key,
      handle,
      options,
      windowId: undefined,
      ready: false,
      hello: hello.resolve,
      stopLock: () => {},
      page: undefined,
      hung: false,
      note: 'none',
      released: false,
      sessionUp: false,
      linger: undefined,
      closeMes: new Map()
    };
    this.#children.set(key, edge);
    // Obligations 1 and 2: the edge follows the peer's sessions, and the
    // tree reads only the current session's `$/tree` messages.
    handle.tree.listen({
      session: (up) => {
        edge.sessionUp = up;
        if (up) {
          // The child learns its binding first; then the model's Open /
          // Readopt (its rejoin messages follow on the same session).
          handle.tree.send({
            op: 'link',
            bound: options.lifetime === 'bound',
            policy: options.policy,
            adoptTimeout: options.adoptTimeout,
            path: this.path,
            lock: this.#lock.name,
            page: this.#page
          } as unknown as JsonRpcParams);
          edge.note = 'none';
          // After a drop, the child's `hello` tells whether it is the
          // same page (Reconnect) or the next one.
          if (!edge.hung) {
            this.#fire({
              type: 'childLinked',
              child: key,
              bound: options.lifetime === 'bound'
            });
            // Released between the child's pages: its next page was told.
            if (edge.linger !== undefined)
              this.whenIdle(() => this.#endLinger(edge));
          }
        } else if (
          edge.note === 'none' &&
          this.#state.children[key]?.linked === true
        ) {
          // E4: a session that drops is not the end of the child's page.
          edge.hung = true;
          this.#fire({ type: 'childSession', child: key, up: false });
        } else {
          this.#childPageEnded(edge);
        }
        this.#childrenChanged();
      },
      message: (params) => this.#fromChild(edge, params)
    });
    handle.peer.onStateChange((state, reason) => {
      if (state !== 'closed') return;
      edge.stopLock();
      if (edge.linger !== undefined) clearTimeout(edge.linger);
      edge.linger = undefined;
      hello.reject(
        new IwpcHandshakeError(
          'The window closed before it joined the window tree'
        )
      );
      if (edge.hung) {
        if (reason === 'windowClosed') {
          this.#childPageEnded(edge);
        } else {
          // One-sided verdict: the connection is over for good while the
          // child's page may live; as if the give-up timer ran out.
          edge.hung = false;
          this.#clearTimer({ kind: 'childGiveUp', child: key });
          this.#fire({
            type: 'timer',
            timer: { kind: 'childGiveUp', child: key }
          });
        }
      }
      if (reason === 'windowClosed') {
        this.#forget(edge);
        // The window is gone for good: a forced close of it is done.
        this.#forcedGiveUpNow(edge);
      }
      this.#children.delete(key);
      this.#prune(key);
      this.#childrenChanged();
    });
    return {
      api: {
        windowId: () => (edge.released ? undefined : edge.windowId),
        lifetime: () => (edge.released ? undefined : options.lifetime),
        closeWindow: (closeOptions) =>
          this.#closeChild(edge, closeOptions ?? {}),
        release: (close) => {
          // Also between the child's pages, or while its session is down:
          // the core tells its next session (T13).
          if (!edge.released && this.#children.get(key) === edge)
            this.#fire({ type: 'releaseChild', child: key });
          this.whenIdle(() => {
            if (edge.linger === undefined) close();
          });
        }
      },
      hello: hello.promise
    };
  }

  /** Child side: the peer to this page's parent. */
  setParent(handle: PeerHandle<ContractDefinition>): {
    readonly api: PeerTreeApi;
    readonly linked: Promise<void>;
    /** The parent's window is closed: its page ended for good. */
    readonly windowClosed: () => void;
  } {
    const linked = settler();
    const edge: ParentEdge = {
      handle,
      note: 'none',
      up: false,
      hung: false,
      gaveUp: false,
      page: undefined,
      linked: linked.resolve,
      stopLock: () => {}
    };
    this.#parent = edge;
    // This instance keeps the page's parent link from now on.
    this.#identity.parentOwner = this;
    // Obligation 1: once per linked session, whether the session ends or
    // the peer closes first. A session that drops with no word that the
    // parent's page ends is not its end (E4): the edge waits, a give-up
    // timer runs.
    const ended = (): void => {
      if (this.#parent !== edge || !edge.up) {
        edge.stopLock();
        return;
      }
      edge.up = false;
      if (this.#frozen) {
        // This page froze, its parent did not end: `resume()` decides.
        edge.stopLock();
        edge.note = 'none';
        this.#frozeLinked = true;
        return;
      }
      if (edge.note === 'none' && this.#state.parent?.status === 'up') {
        edge.hung = true;
        this.#fire({ type: 'parentSession', up: false });
        this.#config.parentHung?.();
        return;
      }
      this.#parentPageEnded(edge, edge.note);
    };
    handle.tree.listen({
      session: (up) => {
        // Linked when the parent's `link` arrives.
        if (!up) ended();
      },
      message: (params) => {
        if (this.#parent !== edge) return parseWire(params) !== undefined;
        if (!this.#identity.confirmed) {
          // Not known yet whether this page is that window: its `hello`
          // waits for the window lock.
          if (parseWire(params) === undefined) return false;
          this.#parked.push(() => {
            if (this.#parent === edge) this.#fromParent(edge, params);
          });
          return true;
        }
        return this.#fromParent(edge, params);
      }
    });
    handle.peer.onStateChange((state, reason) => {
      if (state !== 'closed') return;
      linked.reject(
        new IwpcHandshakeError(
          'The parent closed the connection before it linked this window'
        )
      );
      ended();
      if (this.#parent === edge && edge.hung) {
        if (reason === 'bye' || reason === 'windowClosed') {
          // The parent's page said its last word, or its window closed.
          this.#parentPageEnded(
            edge,
            reason === 'windowClosed' ? 'gone' : edge.note
          );
        } else {
          // One-sided verdict: the connection is over for good while the
          // parent's page may live; as if the give-up timer ran out.
          edge.hung = false;
          edge.gaveUp = true;
          this.#clearTimer({ kind: 'parentGiveUp' });
          this.#fire({ type: 'timer', timer: { kind: 'parentGiveUp' } });
        }
      }
      if (this.#parent !== edge) return;
      this.#parent = undefined;
      // Policy `keep`: connect to the parent's next page while waiting.
      if (this.#state.parent?.status === 'waiting' && !this.#disposed) {
        this.#config.reconnectParent();
      }
    });
    return {
      api: {
        windowId: () =>
          this.#parent === edge && this.#state.parent?.status !== 'none'
            ? this.#parentPath[this.#parentPath.length - 1]
            : undefined,
        lifetime: () => {
          const link = this.#state.parent;
          return link === null ||
            link.status === 'none' ||
            this.#parent !== edge
            ? undefined
            : link.bound
              ? 'bound'
              : 'detached';
        },
        closeWindow: () =>
          Promise.reject(
            new TypeError(
              'closeWindow(): only the parent of a window can close it'
            )
          ),
        release: (close) => {
          if (this.#parent === edge && this.#state.parent?.status === 'up')
            this.#fire({ type: 'releaseParent' });
          this.whenIdle(close);
        }
      },
      linked: linked.promise,
      windowClosed: () => {
        edge.note = 'gone';
      }
    };
  }

  /** Whether a parent connection should be retried (policy `keep`, waiting). */
  get waitingForParent(): boolean {
    return this.#state.parent?.status === 'waiting';
  }

  /** The session to the parent is down while its page may live (E4). */
  get parentHung(): boolean {
    return this.#parent?.hung === true;
  }

  /** The children this tab kept across its reload (policy `keep`), not adopted yet. */
  keptChildren(): readonly KeptChild[] {
    const adopted = new Set(
      [...this.#children.values()].map((edge) => edge.windowId)
    );
    return readKept(this.#store).filter((k) => !adopted.has(k.windowId));
  }

  /**
   * The parent's window is closed (not a reload): a window waiting for it
   * stops waiting now (the adopt timer's outcome, early).
   */
  parentWindowGone(): void {
    if (this.#state.parent?.status !== 'waiting') return;
    this.#clearTimer({ kind: 'adopt' });
    this.#fire({ type: 'timer', timer: { kind: 'adopt' } });
  }

  /** A kept child did not come back: forget it. */
  forgetKept(windowId: WindowId): void {
    writeKept(
      this.#store,
      readKept(this.#store).filter((k) => k.windowId !== windowId)
    );
  }

  /** This window has closed itself, or is about to. */
  get ending(): boolean {
    return this.#ending;
  }

  /**
   * Obligation 5: before this page's peers close, tell the children
   * whether this page ends for good (`gone`: `closeWindow()`, `dispose()`)
   * or may come back (`pagehide`: a reload looks the same).
   */
  goodbye(gone: boolean): void {
    for (const edge of this.#children.values()) {
      edge.handle.tree.send({ op: 'bye', gone } as unknown as JsonRpcParams);
    }
    // The parent learns that this page ends (not a dropped session, E4).
    this.#parent?.handle.tree.send({
      op: 'bye',
      gone
    } as unknown as JsonRpcParams);
  }

  /**
   * `pagehide`: the next page of this window (a reload, a navigation, the
   * same page back from the cache) takes this window's id and edge over.
   * A copy of the storage made while this page lives (a popup opened
   * without `noopener`, a duplicated tab) has no hand-off: a new window.
   */
  handOff(persisted: boolean): void {
    const handoff: Handoff = { windowId: this.#windowId, at: Date.now() };
    write(this.#store, 'handoff', handoff);
    // The window's next page takes the lock (this page may stay in the cache).
    this.#identity.lock.release();
    if (!persisted) pageEnded(this.#config.host);
  }

  /** `pageshow` with `persisted`: this page is back; nothing is handed off. */
  takeBack(): void {
    write(this.#store, 'handoff', undefined);
    this.#identity.lock.hold(this.#windowId, () => {});
  }

  /**
   * An explicit `dispose()` with the page alive releases every edge (T13):
   * children become roots, this window leaves its parent; nothing closes.
   * A page that ends (`pagehide`) does not release: T1 holds.
   */
  release(then: () => void): void {
    for (const [key, link] of Object.entries(this.#state.children)) {
      if (link.linked) this.#fire({ type: 'releaseChild', child: key });
    }
    if (this.#state.parent?.status === 'up') {
      this.#fire({ type: 'releaseParent' });
    }
    this.whenIdle(then);
  }

  /**
   * Runs `work` once no step is running: at once, or after the step that
   * is running and the events it queued (a release asked for from inside
   * a step is not overtaken by the close that follows it).
   */
  whenIdle(work: () => void): void {
    if (this.#running) this.#idle.push(work);
    else work();
  }

  /**
   * `pagehide` with `persisted`: the page goes into the back/forward cache
   * and its sessions end. The tree takes no step for the session to the
   * parent: a frozen page runs none.
   */
  suspend(): void {
    // Before the peers suspend: both sides read this page's end, not a
    // dropped session (a restored page is the next page of its tab).
    this.goodbye(false);
    this.#frozen = true;
    // A held or awaited Web Lock keeps a page out of the cache; the other
    // ends notice this page's sessions end, as they do anyway.
    this.#lock.release();
    for (const edge of this.#children.values()) edge.stopLock();
    this.#parent?.stopLock();
  }

  /**
   * `pageshow` with `persisted`: to the tree, a page restored from the
   * cache is the next page of its tab (obligation 4). An edge that was up
   * waits for the parent's `link` as after a reload (adopt timer); the
   * parent re-links it when the session is back (Readopt). If the parent
   * is gone, the adopt timer decides, as for a reload.
   */
  resume(): void {
    if (!this.#frozen) return;
    this.#frozen = false;
    this.#lock.take();
    this.#page = createEpoch();
    const link = this.#state.parent;
    if (!this.#frozeLinked || link === null || this.#disposed) return;
    this.#frozeLinked = false;
    this.#settleCloseMe({ closed: false, reason: 'gone' });
    // The next page starts with no requests of its own: the frozen page's
    // are over (their windows heard this page end).
    for (const [req, pending] of this.#own) {
      this.#own.delete(req);
      pending.resolve({ closed: false, reason: 'gone' });
    }
    this.#extras.clear();
    this.#refusedBy.clear();
    const [state, effects] = resumedTreeState(link);
    this.#state = state;
    this.#run(effects);
    this.#afterStep();
    if (this.#ending) this.#config.endPage();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#lock.release();
    for (const edge of this.#children.values()) edge.stopLock();
    this.#parent?.stopLock();
    if (this.#identity.parentOwner === this)
      this.#identity.parentOwner = undefined;
    this.#identity.waiters.delete(this.#identified);
    this.#parked.length = 0;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    // Nothing settles them once this instance is gone.
    const error = new IwpcDisposedError(
      'The iwpc instance of this page was disposed'
    );
    const pending: Pending<never>[] = [
      ...this.#own.values(),
      ...this.#closeMe.values(),
      ...this.#queries.values(),
      ...(this.#virtual === undefined ? [] : [this.#virtual])
    ];
    this.#own.clear();
    this.#closeMe.clear();
    this.#queries.clear();
    this.#virtual = undefined;
    for (const entry of pending) entry.reject(error);
    for (const controller of this.#asks.values()) controller.abort();
    this.#asks.clear();
    for (const edge of this.#children.values()) {
      edge.handle.tree.listen(undefined);
      if (edge.linger !== undefined) clearTimeout(edge.linger);
      edge.linger = undefined;
    }
    this.#parent?.handle.tree.listen(undefined);
  }

  /**
   * Waits for the other page's Web Lock on the current session: when it is
   * granted, that page ended, and the session ends as noticed lost.
   */
  #watchLock(
    link: TreeLink,
    name: string | undefined,
    pageEnded: () => boolean
  ): () => void {
    if (name === undefined) return () => {};
    const noticeEnd = link.noticeEnd();
    if (noticeEnd === undefined) return () => {};
    // A granted lock is the page's end, not a drop (T14): the edge is
    // marked ending before its session ends, or ends at once if its
    // session had already dropped. `pageEnded` says whether the session
    // is still to be ended.
    return watchPageLock(this.#config.host, name, () => {
      if (pageEnded()) noticeEnd();
    });
  }

  // -------------------------------------------------------------------------
  // Running the state machine

  #fire(event: TreeEvent): void {
    if (this.#disposed || this.#ending) return;
    this.#queue.push(event);
    if (this.#running) return;
    this.#running = true;
    try {
      for (
        let next = this.#queue.shift();
        next !== undefined;
        next = this.#queue.shift()
      ) {
        const [state, effects] = treeStep(this.#state, next);
        this.#state = state;
        this.#run(effects);
        this.#afterStep();
        if (this.#ending) {
          // Obligation 3: closing is the last word.
          this.#queue.length = 0;
          this.#config.endPage();
          return;
        }
      }
    } finally {
      this.#running = false;
      while (!this.#running && this.#idle.length > 0) this.#idle.shift()?.();
    }
  }

  #run(effects: readonly TreeEffect[]): void {
    for (const effect of effects) {
      switch (effect.type) {
        case 'send':
          if (effect.to === 'parent') this.#sendUp(effect.message);
          else this.#sendDown(effect.child, effect.message);
          break;
        case 'askUser':
          this.#askUser(effect.req);
          break;
        case 'cancelAsk':
          this.#asks.get(effect.req)?.abort();
          this.#asks.delete(effect.req);
          break;
        case 'closeSelf':
          this.#closeSelf(effect.report);
          break;
        case 'dropChild':
          this.#dropChild(effect.child, effect.closed);
          break;
        case 'dropParent':
          this.#dropParent();
          break;
        case 'settle':
          this.#settle(effect.req, effect.result);
          break;
        case 'armTimer':
          this.#armTimer(effect.timer);
          break;
        case 'clearTimer':
          this.#clearTimer(effect.timer);
          break;
      }
    }
  }

  /** After each step: persist the edge, forget what is over, report the path. */
  #afterStep(): void {
    this.#pathChanged();
    if (this.#virtual === undefined && this.#identity.parentOwner === this)
      writeParent(this.#store, this.#stored());
    for (const req of [...this.#extras.keys()]) {
      if (
        !Object.hasOwn(this.#state.parts, req) &&
        !Object.hasOwn(this.#state.own, req) &&
        this.#virtual?.req !== req
      ) {
        this.#extras.delete(req);
        this.#refusedBy.delete(req);
      }
    }
  }

  #lastPath = '';

  /** Children learn this window's path when it changes (it became a root, …). */
  #pathChanged(): void {
    const path = this.path;
    const key = JSON.stringify(path);
    if (key === this.#lastPath) return;
    this.#lastPath = key;
    for (const edge of this.#children.values()) {
      if (edge.ready && !edge.hung && !edge.released)
        edge.handle.tree.send({ op: 'path', path } as unknown as JsonRpcParams);
    }
  }

  #stored(): StoredParent | undefined {
    const link = this.#state.parent;
    if (link === null) return undefined;
    return { link, adoptTimeout: this.#adoptTimeout, path: this.#parentPath };
  }

  // -------------------------------------------------------------------------
  // Effects

  #sendUp(message: TreeMessage): void {
    const virtual = this.#virtual;
    if (
      virtual !== undefined &&
      'req' in message &&
      message.req === virtual.req
    ) {
      // This window stands in for its own parent (the model's origin).
      queueMicrotask(() => this.#virtualOrigin(message));
      return;
    }
    // While the session is down nothing goes up: a session that comes
    // back to the same page re-syncs, another page is not this one's.
    if (this.#parent?.hung === true) return;
    const extras: Record<string, unknown> = {};
    if (message.op === 'no')
      extras['by'] = this.#refusedBy.get(message.req) ?? this.path;
    this.#send(this.#parent?.handle.tree, { ...message, ...extras } as Wire);
  }

  #sendDown(child: ChildKey, message: TreeMessage): void {
    const edge = this.#children.get(child);
    // A session that is back may reach the child's next page before its
    // `hello` says so: nothing for the old page goes out (E4).
    if (edge === undefined || edge.hung) return;
    const wire: Record<string, unknown> = { ...message };
    if (message.op === 'ask' || message.op === 'close') {
      const extras = this.#extras.get(message.req);
      wire['from'] = extras?.from ?? this.path;
      if (extras?.timeout !== undefined) wire['timeout'] = extras.timeout;
      if (extras?.issued !== undefined) wire['issued'] = extras.issued;
    }
    this.#send(edge.handle.tree, wire as unknown as Wire);
  }

  #send(link: TreeLink | undefined, wire: Wire): void {
    link?.send(wire as unknown as JsonRpcParams);
  }

  #virtualOrigin(message: TreeMessage): void {
    const virtual = this.#virtual;
    if (virtual === undefined) return;
    const deliver = (reply: TreeMessage): void =>
      this.#fire({ type: 'received', from: 'parent', message: reply });
    switch (message.op) {
      case 'yes':
        deliver({ op: 'close', req: virtual.req, forced: false });
        return;
      case 'no': {
        const by = this.#refusedBy.get(virtual.req) ?? this.path;
        deliver({ op: 'release', req: virtual.req });
        this.#virtual = undefined;
        this.#state = { ...this.#state, parent: virtual.prev };
        virtual.resolve({ closed: false, reason: 'refused', by });
        return;
      }
      case 'closed':
        virtual.resolve({ closed: true });
        return;
      default:
        return;
    }
  }

  /** Runs the close guards for an ask (Decide): any refusal, error or timeout says no. */
  #askUser(req: RequestId): void {
    const controller = new AbortController();
    this.#asks.set(req, controller);
    const extras = this.#extras.get(req);
    const full =
      extras?.timeout ??
      this.#config.closeRequestTimeout ??
      DEFAULT_CLOSE_REQUEST_TIMEOUT;
    // The time runs from when the request was issued (one clock for the
    // windows of a browser): a request held up by a dropped session does
    // not get its full time again.
    const now = Date.now();
    const issued = Math.min(extras?.issued ?? now, now);
    const timeout = Math.max(0, issued + full - now);
    const request = Object.freeze({
      from: extras?.from ?? [],
      signal: controller.signal
    });
    const guards = [...this.#guards];
    const answer = Promise.all(
      guards.map(async (guard) => (await guard(request)) !== false)
    ).then(
      (answers) => answers.every(Boolean),
      () => false
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), clampDelay(timeout));
    });
    controller.signal.addEventListener('abort', () => clearTimeout(timer), {
      once: true
    });
    void Promise.race([answer, timedOut]).then((yes) => {
      clearTimeout(timer);
      if (controller.signal.aborted || this.#asks.get(req) !== controller)
        return;
      this.#asks.delete(req);
      this.#fire({ type: 'decide', req, yes });
    });
  }

  /** Obligation 3: post `closed` for the request (if any), then end the page. */
  #closeSelf(report: RequestId | null): void {
    if (report !== null) this.#sendUp({ op: 'closed', req: report });
    // The page ends once this step's effects ran (`#fire`); nothing after
    // them is read or sent.
    this.#ending = true;
    // This window is closing: its own `closeWindow()` is done (asked of
    // its parent, or standing in for one).
    this.#settleCloseMe({ closed: true });
    const virtual = this.#virtual;
    this.#virtual = undefined;
    virtual?.resolve({ closed: true });
  }

  #settleCloseMe(result: CloseResult): void {
    for (const [id, entry] of this.#closeMe) {
      this.#closeMe.delete(id);
      entry.resolve(result);
    }
  }

  /**
   * Obligation 9: a child that reported `closed` is dropped, its calls
   * rejected. A child let go of while its page may live (released,
   * unreachable) is not closed: its peer ends (`unlink` went first).
   */
  #dropChild(key: ChildKey, closed: boolean): void {
    const edge = this.#children.get(key);
    if (edge === undefined) return;
    this.#forget(edge);
    if (!closed) {
      edge.released = true;
      if (
        this.#state.children[key]?.released === true &&
        (edge.hung || !edge.sessionUp) &&
        !this.#disposed
      ) {
        // Released while no session reaches the child's page: the next
        // session carries `unlink` (Reconnect, or ReadoptReleased); the
        // peer stays until then, at most the child's adopt timeout.
        edge.linger ??= setTimeout(
          () => this.#endLinger(edge),
          clampDelay(edge.options.adoptTimeout)
        );
        this.#childrenChanged();
        return;
      }
      edge.hung = false;
      edge.handle.close();
      return;
    }
    // A child that could not close itself (an iframe, a window not opened
    // by script) is closed or removed by its parent.
    try {
      edge.options.discard?.();
    } catch {
      // A window this page may not close: its peer still ends below.
    }
    edge.handle.gone('windowClosed');
  }

  /** A released edge whose next session carried `unlink`: its peer ends. */
  #endLinger(edge: ChildEdge): void {
    if (edge.linger === undefined) return;
    clearTimeout(edge.linger);
    edge.linger = undefined;
    edge.hung = false;
    edge.handle.close();
  }

  /** This window is a root now: the peer to its former parent ends. */
  #dropParent(): void {
    const edge = this.#parent;
    if (edge === undefined) return;
    // Given up on (the session stayed down), or released by either side.
    const reason = edge.hung || edge.gaveUp ? 'unreachable' : 'released';
    edge.hung = false;
    this.#parentPath = [];
    this.#settleCloseMe({ closed: false, reason });
    edge.handle.close();
  }

  /** The child's page ended (its goodbye, or its window closed): ParentDetect. */
  #childPageEnded(edge: ChildEdge): void {
    edge.ready = false;
    edge.stopLock();
    edge.hung = false;
    edge.note = 'none';
    this.#fire({ type: 'childEnded', child: edge.key });
    this.#forcedTargetEnded(edge);
  }

  /** The parent's page ended: ChildDetect. */
  #parentPageEnded(
    edge: ParentEdge,
    goodbye: 'none' | 'gone' | 'ending'
  ): void {
    edge.hung = false;
    edge.note = 'none';
    edge.stopLock();
    this.#settleCloseMe({ closed: false, reason: 'gone' });
    this.#fire({ type: 'parentEnded', goodbye });
  }

  /** A child whose peer closed: nothing of it is left in the tree state. */
  #prune(key: ChildKey): void {
    if (this.#state.children[key]?.linked === true) return;
    const children = { ...this.#state.children };
    delete children[key];
    const own = { ...this.#state.own };
    for (const [req, r] of Object.entries(own)) {
      if (r.target === key && r.phase === 'done') delete own[req];
    }
    this.#state = { ...this.#state, children, own };
  }

  #settle(req: RequestId, result: CoreResult): void {
    const resolve = this.#own.get(req)?.resolve;
    if (resolve === undefined) return;
    this.#own.delete(req);
    if (result.closed) {
      resolve({ closed: true });
    } else if (result.reason === 'refused') {
      resolve({
        closed: false,
        reason: 'refused',
        by: this.#refusedBy.get(req) ?? []
      });
    } else {
      resolve({ closed: false, reason: result.reason });
    }
  }

  /** Obligation 6: the adopt and give-up timers. */
  #armTimer(timer: TreeTimer): void {
    const key = timerKey(timer);
    this.#clearTimer(timer);
    // Obligation 6. The give-up times of a dropped session are the edge's
    // adopt timeout: how long a page may be away before its parent or
    // child concludes it is not coming back.
    const ms =
      timer.kind === 'adopt' || timer.kind === 'parentGiveUp'
        ? this.#adoptTimeout
        : timer.kind === 'childGiveUp'
          ? (this.#children.get(timer.child)?.options.adoptTimeout ??
            DEFAULT_ADOPT_TIMEOUT)
          : (this.#edgeOf(timer.req)?.options.adoptTimeout ??
            DEFAULT_ADOPT_TIMEOUT);
    this.#timers.set(
      key,
      setTimeout(() => {
        this.#timers.delete(key);
        this.#fire({ type: 'timer', timer });
      }, clampDelay(ms))
    );
  }

  #clearTimer(timer: TreeTimer): void {
    const key = timerKey(timer);
    const handle = this.#timers.get(key);
    if (handle !== undefined) clearTimeout(handle);
    this.#timers.delete(key);
  }

  #edgeOf(req: RequestId): ChildEdge | undefined {
    const target = Object.hasOwn(this.#state.own, req)
      ? this.#state.own[req]?.target
      : undefined;
    return target === undefined ? undefined : this.#children.get(target);
  }

  // -------------------------------------------------------------------------
  // Messages

  /** `false`: malformed or misplaced (reported as `invalidTree`). */
  #fromParent(edge: ParentEdge, params: JsonRpcParams | undefined): boolean {
    const wire = parseWire(params);
    if (wire === undefined) return false;
    switch (wire.op) {
      case 'link': {
        const hello = {
          op: 'hello',
          windowId: this.#windowId,
          page: this.#page,
          lock: this.#lock.name
        } as unknown as JsonRpcParams;
        if (edge.hung) {
          if (wire.page !== undefined && wire.page === edge.page) {
            // Reconnect (E4): the same page; it re-sends its state, this
            // window its answers and its own unanswered `closeMe`s.
            edge.hung = false;
            edge.up = true;
            edge.handle.tree.send(hello);
            this.#fire({ type: 'parentSession', up: true });
            for (const entry of this.#closeMe.values())
              this.#send(edge.handle.tree, entry.wire);
            return true;
          }
          // Another page of the parent's tab: the old one ended.
          this.#parentPageEnded(edge, 'ending');
        }
        this.#parentPath = wire.path;
        this.#adoptTimeout = wire.adoptTimeout;
        edge.up = true;
        edge.page = wire.page;
        this.#fire({
          type: 'parentLinked',
          bound: wire.bound,
          policy: wire.policy
        });
        edge.linked();
        edge.handle.tree.send(hello);
        // Obligation 1: noticing the parent page's end (layer 2).
        edge.stopLock();
        edge.stopLock = this.#watchLock(edge.handle.tree, wire.lock, () => {
          if (this.#parent !== edge) return false;
          if (edge.hung) {
            this.#parentPageEnded(edge, 'ending');
            return false;
          }
          edge.note = 'ending';
          return true;
        });
        return true;
      }
      case 'bye':
        edge.note = wire.gone ? 'gone' : 'ending';
        return true;
      case 'path':
        if (!edge.up) return true;
        this.#parentPath = wire.path;
        this.#pathChanged();
        return true;
      case 'query':
        this.tree({ timeout: wire.timeout * 0.8 }).then(
          (node) =>
            edge.handle.tree.send({
              op: 'reply',
              id: wire.id,
              node
            } as unknown as JsonRpcParams),
          // Disposed meanwhile: the parent's query times out.
          () => undefined
        );
        return true;
      case 'closeMeResult':
        this.#closeMe.get(wire.id)?.resolve(wire.result);
        this.#closeMe.delete(wire.id);
        return true;
      case 'ask':
      case 'close':
        if (!this.#extras.has(wire.req)) {
          this.#extras.set(wire.req, {
            from: wire.from ?? [],
            ...(wire.timeout === undefined ? {} : { timeout: wire.timeout }),
            ...(wire.issued === undefined ? {} : { issued: wire.issued })
          });
        }
        this.#fire({ type: 'received', from: 'parent', message: model(wire) });
        return true;
      case 'release':
      case 'sync':
      case 'unlink':
        this.#fire({ type: 'received', from: 'parent', message: model(wire) });
        return true;
      default:
        // A message for a parent, sent by one.
        return false;
    }
  }

  /** `false`: malformed, misplaced or hostile (reported as `invalidTree`). */
  #fromChild(edge: ChildEdge, params: JsonRpcParams | undefined): boolean {
    const wire = parseWire(params);
    if (wire === undefined) return false;
    switch (wire.op) {
      case 'hello':
        return this.#hello(edge, wire.windowId, wire.page, wire.lock);
      case 'bye':
        edge.note = wire.gone ? 'gone' : 'ending';
        return true;
      case 'reply':
        this.#queries.get(wire.id)?.resolve(wire.node);
        return true;
      case 'closeMe': {
        // A `closeMe` re-sent after a dropped session is answered, not run
        // twice: the answer of the first goes out again.
        let entry = edge.closeMes.get(wire.id);
        if (entry === undefined) {
          const created: CloseMeEntry = {
            result: this.#closeChild(edge, {
              force: wire.force,
              ...(wire.timeout === undefined ? {} : { timeout: wire.timeout })
            }),
            settled: false
          };
          entry = created;
          const settled = (): void => {
            created.settled = true;
          };
          created.result.then(settled, settled);
          edge.closeMes.set(wire.id, created);
          // Only answered ones are forgotten: a pending one re-sent after a
          // drop must not run twice.
          if (edge.closeMes.size > CLOSE_ME_MEMORY) {
            for (const [id, old] of edge.closeMes) {
              if (!old.settled) continue;
              edge.closeMes.delete(id);
              break;
            }
          }
        }
        entry.result.then(
          (answer) =>
            edge.handle.tree.send({
              op: 'closeMeResult',
              id: wire.id,
              result: answer
            } as unknown as JsonRpcParams),
          // Disposed meanwhile: the child's own instance settles it.
          () => undefined
        );
        return true;
      }
      case 'no':
        // Only for a request outstanding on this edge: a child cannot
        // name the refuser of a request it was not asked about.
        if (!this.#outstanding(wire.req, edge.key)) return true;
        if (wire.by !== undefined && !this.#refusedBy.has(wire.req)) {
          this.#refusedBy.set(wire.req, wire.by);
        }
        this.#fire({
          type: 'received',
          from: 'child',
          child: edge.key,
          message: model(wire)
        });
        return true;
      case 'yes':
      case 'closed':
      case 'unlink':
        this.#fire({
          type: 'received',
          from: 'child',
          child: edge.key,
          message: model(wire)
        });
        return true;
      default:
        // A message for a child, sent by one.
        return false;
    }
  }

  /** The request is one this window asked `child` about, and waits on. */
  #outstanding(req: RequestId, child: ChildKey): boolean {
    const own = Object.hasOwn(this.#state.own, req)
      ? this.#state.own[req]
      : undefined;
    if (own !== undefined) return own.target === child;
    const part = Object.hasOwn(this.#state.parts, req)
      ? this.#state.parts[req]
      : undefined;
    return (
      part !== undefined &&
      (part.state === 'asked' || part.state === 'accepted') &&
      part.asked.includes(child)
    );
  }

  /**
   * A child's `hello`: its window id (fixed for the edge, and not one a
   * sibling already has) and its page (E4: after a drop, the same page is
   * a reconnect, another one a reload).
   */
  #hello(
    edge: ChildEdge,
    windowId: WindowId,
    page: string | undefined,
    lock: string | undefined
  ): boolean {
    // The same page keeps its id; the next page of the child's window
    // (after a drop or between pages) may not have it (its page died
    // without handing it over): it is the same window to this edge.
    const nextPage = edge.hung || !edge.ready;
    if (edge.windowId !== undefined && edge.windowId !== windowId && !nextPage)
      return false;
    for (const other of this.#children.values()) {
      if (other !== edge && other.windowId === windowId) return false;
    }
    if (edge.windowId !== undefined && edge.windowId !== windowId) {
      this.#forget(edge);
    }
    edge.windowId = windowId;
    edge.ready = true;
    const lingering = edge.linger !== undefined;
    if (edge.hung) {
      edge.hung = false;
      if (page !== undefined && page === edge.page) {
        this.#fire({ type: 'childSession', child: edge.key, up: true });
      } else {
        // The next page of the child's tab: the old one ended.
        this.#childPageEnded(edge);
        edge.ready = true;
        this.#fire({
          type: 'childLinked',
          child: edge.key,
          bound: edge.options.lifetime === 'bound'
        });
      }
    }
    edge.page = page;
    if (lingering) {
      // Released while the session was down: this session carried
      // `unlink` (to the same page, or its next one); the peer ends.
      this.whenIdle(() => this.#endLinger(edge));
      return true;
    }
    // Obligation 1: noticing the child page's end (layer 2).
    edge.stopLock();
    edge.stopLock = this.#watchLock(edge.handle.tree, lock, () => {
      if (this.#children.get(edge.key) !== edge) return false;
      if (edge.hung) {
        this.#childPageEnded(edge);
        this.#childrenChanged();
        return false;
      }
      edge.note = 'ending';
      return true;
    });
    edge.hello();
    if (edge.options.keep !== undefined) this.#remember(edge);
    this.#childrenChanged();
    return true;
  }

  #closeChild(
    edge: ChildEdge,
    options: CloseWindowOptions
  ): Promise<CloseResult> {
    try {
      checkDuration(options.timeout, 'timeout');
    } catch (error) {
      return Promise.reject(error);
    }
    if (!this.#children.has(edge.key)) {
      return Promise.resolve({ closed: false, reason: 'gone' });
    }
    if (this.#state.children[edge.key]?.linked !== true) {
      // Between pages: nothing to ask. A forced close of a window this
      // page holds closes it from here; its bound descendants see their
      // parent's window closed and follow (T1).
      if (options.force !== true || edge.options.discard === undefined) {
        return Promise.resolve({ closed: false, reason: 'gone' });
      }
      try {
        edge.options.discard();
      } catch {
        return Promise.resolve({ closed: false, reason: 'gone' });
      }
      return Promise.resolve({ closed: true });
    }
    const req = this.#requestId();
    const forced = options.force === true;
    return new Promise((resolve, reject) => {
      this.#own.set(req, { resolve, reject });
      this.#extras.set(req, {
        from: this.path,
        issued: Date.now(),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout })
      });
      this.#fire({ type: 'request', req, child: edge.key, forced });
      if (forced) this.#forcedTargetEnded(edge);
    });
  }

  /**
   * A forced close follows the window (T11): where this page has a
   * reference to it, the window is closed directly; once it is closed the
   * request needs no waiting (the model's ForcedGiveUp, early).
   */
  #forcedTargetEnded(edge: ChildEdge): void {
    const forced = Object.entries(this.#state.own).some(
      ([, r]) => r.target === edge.key && r.forced && r.phase === 'closing'
    );
    if (!forced || this.#state.children[edge.key]?.linked === true) return;
    try {
      edge.options.discard?.();
    } catch {
      // Not closable from here: the give-up timer settles it.
    }
  }

  #forcedGiveUpNow(edge: ChildEdge): void {
    for (const [req, r] of Object.entries(this.#state.own)) {
      if (r.target === edge.key && r.forced && r.phase === 'closing') {
        this.#clearTimer({ kind: 'forcedGiveUp', req });
        this.#fire({ type: 'timer', timer: { kind: 'forcedGiveUp', req } });
      }
    }
  }

  #queryChild(edge: ChildEdge, timeout: number): Promise<WindowNode> {
    const lifetime = edge.options.lifetime;
    if (!edge.ready || edge.hung) {
      return Promise.resolve({
        windowId: edge.windowId,
        lifetime,
        state: 'reconnecting',
        children: []
      });
    }
    const id = createEpoch();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#queries.delete(id);
        resolve({
          windowId: edge.windowId,
          lifetime,
          state: 'unresponsive',
          children: []
        });
      }, clampDelay(timeout));
      this.#queries.set(id, {
        resolve: (node) => {
          clearTimeout(timer);
          this.#queries.delete(id);
          resolve({ ...node, lifetime });
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      edge.handle.tree.send({
        op: 'query',
        id,
        timeout
      } as unknown as JsonRpcParams);
    });
  }

  #requestId(): RequestId {
    return requestId(this.#windowId, this.#nextRequest++);
  }

  #childrenChanged(): void {
    const next: ChildInfo[] = [];
    for (const edge of this.#children.values()) {
      if (!edge.ready || edge.released || edge.windowId === undefined) continue;
      next.push(
        Object.freeze({
          windowId: edge.windowId,
          lifetime: edge.options.lifetime,
          peer: edge.handle.peer as Peer<ContractDefinition>
        })
      );
    }
    const prev = this.#childrenSnapshot;
    if (
      prev.length === next.length &&
      prev.every(
        (c, i) => c.windowId === next[i]?.windowId && c.peer === next[i]?.peer
      )
    ) {
      return;
    }
    this.#childrenSnapshot = Object.freeze(next);
    for (const listener of [...this.#childListeners])
      listener(this.#childrenSnapshot);
  }

  #remember(edge: ChildEdge): void {
    const keep = edge.options.keep;
    if (keep === undefined || edge.windowId === undefined) return;
    const windowId = edge.windowId;
    const kept = readKept(this.#store).filter((k) => k.windowId !== windowId);
    kept.push({
      ...keep,
      windowId,
      lifetime: edge.options.lifetime,
      adoptTimeout: edge.options.adoptTimeout
    });
    writeKept(this.#store, kept);
  }

  #forget(edge: ChildEdge): void {
    if (edge.windowId === undefined || edge.options.keep === undefined) return;
    const windowId = edge.windowId;
    writeKept(
      this.#store,
      readKept(this.#store).filter((k) => k.windowId !== windowId)
    );
  }
}

/**
 * Obligation 8: a request id is unique across windows (it starts with the
 * asking window's id) and never an array-index string (it has a `:`), so
 * `own` and `parts` keep the order requests arrived in.
 */
export function requestId(windowId: WindowId, n: number): RequestId {
  // Not guessable (#92, finding 4): another window cannot name a request
  // it was not told about.
  return `${windowId}:${n}.${createEpoch()}`;
}

// ---------------------------------------------------------------------------
// Re-adoption beacon

const BEACON = 'iwpc:adopt';

/**
 * Posted by a child waiting for its parent's tab (policy `keep`) to
 * `window.opener` with the parent's origin as `targetOrigin`: the new page
 * learns from it which window is the kept child with that id. Not JSON-RPC,
 * so every handshake ignores it.
 */
export function adoptBeacon(windowId: WindowId): unknown {
  return { [BEACON]: windowId };
}

export function isAdoptBeacon(data: unknown, windowId: WindowId): boolean {
  return (
    typeof data === 'object' &&
    data !== null &&
    (data as Record<string, unknown>)[BEACON] === windowId
  );
}

// ---------------------------------------------------------------------------
// Wire

function settler(): {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
} {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  // Rejected after it resolved, or never awaited: not an unhandled rejection.
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function model(wire: Wire): TreeMessage {
  switch (wire.op) {
    case 'close':
      return { op: 'close', req: wire.req, forced: wire.forced };
    case 'unlink':
      return { op: 'unlink' };
    case 'sync':
      return { op: 'sync', reqs: wire.reqs };
    case 'ask':
    case 'release':
    case 'yes':
    case 'no':
    case 'closed':
      return { op: wire.op, req: wire.req };
    default:
      throw new Error('not a model message');
  }
}

/** Ids on the wire: window ids, pages, request ids (#82: bounded). */
const MAX_ID = 128;
/** Paths, refusers and request lists on the wire. */
const MAX_LIST = 256;
/** The longest delay `setTimeout` honours. */
const MAX_DELAY = 2_147_483_647;

/** `ms` as `setTimeout` honours it: `Infinity` waits as long as a timer can. */
export function clampDelay(ms: number): number {
  return Math.min(ms, MAX_DELAY);
}

const isString = (x: unknown): x is string => typeof x === 'string';
const isId = (x: unknown): x is string =>
  typeof x === 'string' && x !== '' && x.length <= MAX_ID;
const isPath = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.length <= MAX_LIST && x.every(isId);

/**
 * A duration from another window: a positive number of milliseconds,
 * at most what a timer honours; anything else is not one (#92, finding 7).
 */
function wireDuration(x: unknown): number | undefined {
  return typeof x === 'number' && x > 0 ? Math.min(x, MAX_DELAY) : undefined;
}

/** A `$/tree` message, or undefined for anything malformed (reported as `invalidTree`). */
export function parseWire(params: JsonRpcParams | undefined): Wire | undefined {
  if (typeof params !== 'object' || params === null || Array.isArray(params))
    return undefined;
  const p = params as Record<string, unknown>;
  const op = p['op'];
  switch (op) {
    case 'ask':
    case 'release':
    case 'yes':
    case 'no':
    case 'closed':
    case 'close': {
      if (!isId(p['req'])) return undefined;
      if (op === 'close' && typeof p['forced'] !== 'boolean') return undefined;
      const from = p['from'];
      const by = p['by'];
      const timeout = wireDuration(p['timeout']);
      const issued = p['issued'];
      return {
        op,
        req: p['req'],
        ...(op === 'close' ? { forced: p['forced'] as boolean } : {}),
        ...(isPath(from) ? { from } : {}),
        ...(isPath(by) ? { by } : {}),
        ...(timeout === undefined ? {} : { timeout }),
        ...(typeof issued === 'number' && Number.isFinite(issued)
          ? { issued }
          : {})
      } as Wire;
    }
    case 'unlink':
      return { op };
    case 'sync': {
      const reqs = p['reqs'];
      return isPath(reqs) ? { op, reqs } : undefined;
    }
    case 'link': {
      const { bound, policy, path, page } = p;
      const adoptTimeout = wireDuration(p['adoptTimeout']);
      if (
        typeof bound !== 'boolean' ||
        (policy !== 'close' && policy !== 'keep') ||
        adoptTimeout === undefined ||
        !isPath(path) ||
        (page !== undefined && !isId(page))
      ) {
        return undefined;
      }
      const lock = pageLockName(p['lock']);
      return {
        op,
        bound,
        policy,
        adoptTimeout,
        path,
        ...(page === undefined ? {} : { page }),
        ...(lock === undefined ? {} : { lock })
      };
    }
    case 'hello': {
      const page = p['page'];
      if (!isId(p['windowId']) || (page !== undefined && !isId(page)))
        return undefined;
      const lock = pageLockName(p['lock']);
      return {
        op,
        windowId: p['windowId'],
        ...(page === undefined ? {} : { page }),
        ...(lock === undefined ? {} : { lock })
      };
    }
    case 'bye':
      return { op, gone: p['gone'] === true };
    case 'path':
      return isPath(p['path']) ? { op, path: p['path'] } : undefined;
    case 'query': {
      const timeout = wireDuration(p['timeout']);
      return isId(p['id']) && timeout !== undefined
        ? { op, id: p['id'], timeout }
        : undefined;
    }
    case 'reply':
      return isString(p['id']) && isNode(p['node'])
        ? { op, id: p['id'], node: p['node'] }
        : undefined;
    case 'closeMe': {
      const timeout = wireDuration(p['timeout']);
      return isId(p['id'])
        ? {
            op,
            id: p['id'],
            force: p['force'] === true,
            ...(timeout === undefined ? {} : { timeout })
          }
        : undefined;
    }
    case 'closeMeResult':
      return isString(p['id']) && isResult(p['result'])
        ? { op, id: p['id'], result: p['result'] }
        : undefined;
    default:
      return undefined;
  }
}

function isNode(x: unknown, depth = 0): x is WindowNode {
  if (depth > 64 || typeof x !== 'object' || x === null) return false;
  const n = x as Record<string, unknown>;
  return (
    (n['windowId'] === undefined || isString(n['windowId'])) &&
    ['bound', 'detached', 'root'].includes(n['lifetime'] as string) &&
    ['connected', 'reconnecting', 'unresponsive'].includes(
      n['state'] as string
    ) &&
    Array.isArray(n['children']) &&
    n['children'].every((c) => isNode(c, depth + 1))
  );
}

function isResult(x: unknown): x is CloseResult {
  if (typeof x !== 'object' || x === null) return false;
  const r = x as Record<string, unknown>;
  if (r['closed'] === true) return true;
  if (r['closed'] !== false) return false;
  if (r['reason'] === 'refused') return isPath(r['by']);
  return ['reloaded', 'gone', 'released', 'unreachable'].includes(
    r['reason'] as string
  );
}

function timerKey(timer: TreeTimer): string {
  switch (timer.kind) {
    case 'adopt':
    case 'parentGiveUp':
      return timer.kind;
    case 'forcedGiveUp':
      return `giveUp:${timer.req}`;
    case 'childGiveUp':
      return `childGiveUp:${timer.child}`;
  }
}

// ---------------------------------------------------------------------------
// sessionStorage (obligation 4). Every access may throw (opaque origins,
// storage disabled): the tree then works for this page only.

/** One window's area: `iwpc:tree:` and, in a frame, its place among frames. */
interface Store {
  readonly host: Window;
  readonly prefix: string;
}

function storage(host: Window): Storage | undefined {
  try {
    return host.sessionStorage;
  } catch {
    return undefined;
  }
}

function read(store: Store, key: string): unknown {
  try {
    const raw = storage(store.host)?.getItem(store.prefix + key);
    return raw === null || raw === undefined
      ? undefined
      : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

function write(store: Store, key: string, value: unknown): void {
  try {
    const area = storage(store.host);
    if (value === undefined) area?.removeItem(store.prefix + key);
    else area?.setItem(store.prefix + key, JSON.stringify(value));
  } catch {
    // Not persisted: a reload starts this window as a new one.
  }
}

/**
 * A tab's `sessionStorage` is shared by its same-origin frames: each frame
 * keeps its tree state apart, so an `iframe` never reads its embedder's
 * or a sibling's state. A same-origin frame keys it on its own `iframe`
 * element (a `data-iwpc-frame` attribute it sets there): the element
 * stays across the frame's reloads, and a new element is a new window
 * whatever its place. A frame whose element it cannot reach (another
 * origin than its embedder) keys it on its place among its parent's
 * frames (index path from the top); a place can be taken by another
 * frame, so such a frame takes its state back only on a reload.
 */
function frameKey(host: Window): {
  readonly key: string;
  readonly kind: Place;
} {
  try {
    if (host.parent === host) return { key: '', kind: 'top' };
  } catch {
    return { key: `frame:${createEpoch()}:`, kind: 'index' };
  }
  try {
    // Only where the embedder is of this origin: WebKit reports a reach
    // into another origin's document as an error even when it is caught.
    const ancestors = (host.location as { ancestorOrigins?: DOMStringList })
      .ancestorOrigins;
    const embedder = ancestors === undefined ? undefined : ancestors[0];
    // `self.origin`: "null" in a sandboxed frame, whatever its URL.
    const own = (host as { origin?: string }).origin ?? host.location.origin;
    if (embedder !== undefined && embedder !== own)
      throw new Error('cross-origin');
    const element = host.frameElement as {
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
    } | null;
    if (element !== null && element !== undefined) {
      let key = element.getAttribute(FRAME_ATTRIBUTE);
      if (!isId(key)) {
        key = createEpoch();
        element.setAttribute(FRAME_ATTRIBUTE, key);
      }
      return { key: `frame:${key}:`, kind: 'element' };
    }
  } catch {
    // Not reachable: the index path below.
  }
  const path: number[] = [];
  try {
    let w: Window = host;
    for (let depth = 0; depth < 64; depth++) {
      const parent = w.parent;
      if (parent === w) break;
      let index = -1;
      for (let i = 0; i < parent.frames.length; i++) {
        if (parent.frames[i] === w) {
          index = i;
          break;
        }
      }
      if (index < 0) return { key: `frame:${createEpoch()}:`, kind: 'index' };
      path.unshift(index);
      w = parent;
    }
  } catch {
    // Not reachable: a window of its own, not persisted across reloads.
    return { key: `frame:${createEpoch()}:`, kind: 'index' };
  }
  return { key: `frame:${path.join('.')}:`, kind: 'index' };
}

/** How a window's stored state is found: see `frameKey`. */
type Place = 'top' | 'element' | 'index';

const FRAME_ATTRIBUTE = 'data-iwpc-frame';

/** What `pagehide` leaves for the next page of the window. */
interface Handoff {
  readonly windowId: WindowId;
  /** `Date.now()` at `pagehide`. */
  readonly at: number;
}

/**
 * This page's identity, shared by every instance created in it (React's
 * StrictMode creates, disposes and creates again; a page may run two):
 * taken once per page, and the stored parent link has one owner.
 */
interface PageIdentity {
  readonly store: Store;
  windowId: WindowId;
  /** This page took the window's id and state from its previous page. */
  inherited: boolean;
  /** The instance that keeps the parent link (resumes and stores it). */
  parentOwner: object | undefined;
  /** `iwpc:window:<id>`, held while this page shows the window. */
  readonly lock: WindowLock;
  /** The lock answered: the id is this page's (or it was taken anew). */
  confirmed: boolean;
  /** Instances to tell once confirmed (`false`: the id changed). */
  readonly waiters: Set<(kept: boolean) => void>;
}

const PAGES = new WeakMap<object, PageIdentity>();

/** This page's identity (finding 1): taken by the first instance of the page. */
function pageIdentity(host: Window): PageIdentity {
  const known = PAGES.get(host);
  if (known !== undefined) return known;
  const place = frameKey(host);
  const store: Store = { host, prefix: STORAGE + place.key };
  const taken = takeIdentity(store, place.kind);
  const identity: PageIdentity = {
    store,
    ...taken,
    parentOwner: undefined,
    lock: new WindowLock(host),
    confirmed: false,
    waiters: new Set()
  };
  PAGES.set(host, identity);
  claimWindow(identity);
  return identity;
}

/**
 * Takes the window's lock. Held by a live page: this page is a copy of
 * that window (finding 5), so it takes a new id and forgets the stored
 * edge and kept children.
 */
function claimWindow(identity: PageIdentity): void {
  identity.confirmed = false;
  identity.lock.hold(identity.windowId, (ours) => {
    if (!ours) {
      const windowId = createEpoch();
      write(identity.store, 'windowId', windowId);
      write(identity.store, 'parent', undefined);
      write(identity.store, 'kept', undefined);
      identity.windowId = windowId;
      identity.inherited = false;
      identity.lock.hold(windowId, () => {});
    }
    identity.confirmed = true;
    for (const waiter of [...identity.waiters]) waiter(ours);
  });
}

/** `pagehide` (not into the cache): the next page takes its identity anew. */
function pageEnded(host: Window): void {
  PAGES.delete(host);
}

/** `PerformanceNavigationTiming.type` of this page, when the browser says. */
function navigationType(host: Window): string | undefined {
  try {
    const entry = host.performance?.getEntriesByType?.('navigation')[0] as
      | { readonly type?: unknown }
      | undefined;
    return typeof entry?.type === 'string' ? entry.type : undefined;
  } catch {
    return undefined;
  }
}

/** The first document of a new top-level browsing context (a popup, a new tab). */
function newContext(host: Window): boolean {
  try {
    return (
      navigationType(host) === 'navigate' &&
      host.history.length <= 1 &&
      (host.document as { wasDiscarded?: boolean }).wasDiscarded !== true
    );
  } catch {
    return false;
  }
}

/** The page was reloaded (by the user after a crash, or a discarded tab). */
function reloaded(host: Window): boolean {
  try {
    return (
      navigationType(host) === 'reload' ||
      (host.document as { wasDiscarded?: boolean }).wasDiscarded === true
    );
  } catch {
    return false;
  }
}

/**
 * Finding 1: this window's id, and whether the page takes the window's
 * stored state (the edge to its parent, its kept children) over.
 *
 * - The previous page handed its id over at `pagehide` (a reload, a
 *   navigation, a page leaving the cache) and not long ago (the longest
 *   adopt timeout stored: past it nothing waits for this window).
 * - Or the page was reloaded with no hand-over: the previous page died
 *   without `pagehide` (a crash, a discarded tab).
 *
 * Anything else is a copy of the storage or nothing: the first document
 * of a new browsing context (a popup opened without `noopener`) never
 * takes it, nor a stale hand-over. A frame keyed by its place takes it
 * only on a reload (another frame may have taken its place).
 */
function takeIdentity(
  store: Store,
  place: Place
): { readonly windowId: WindowId; readonly inherited: boolean } {
  const stored = read(store, 'windowId');
  const handoff = read(store, 'handoff') as Partial<Handoff> | undefined;
  write(store, 'handoff', undefined);
  const host = store.host;
  let fresh = false;
  if (
    isId(stored) &&
    handoff?.windowId === stored &&
    typeof handoff.at === 'number'
  ) {
    const age = Date.now() - handoff.at;
    fresh = age >= 0 && age <= handoffLifetime(store);
  }
  const fromReload = reloaded(host);
  const inherited =
    isId(stored) &&
    !(place === 'top' && newContext(host)) &&
    (place === 'index' ? fromReload && fresh : fresh || fromReload);
  if (inherited) return { windowId: stored, inherited: true };
  const windowId = createEpoch();
  write(store, 'windowId', windowId);
  write(store, 'parent', undefined);
  write(store, 'kept', undefined);
  return { windowId, inherited: false };
}

/** How long a hand-over is good for: the longest adopt timeout stored. */
function handoffLifetime(store: Store): number {
  let longest = DEFAULT_ADOPT_TIMEOUT;
  const parent = readParent(store);
  if (parent !== undefined) longest = Math.max(longest, parent.adoptTimeout);
  for (const kept of readKept(store))
    longest = Math.max(longest, kept.adoptTimeout);
  return longest;
}

function readParent(store: Store): StoredParent | undefined {
  const value = read(store, 'parent') as Partial<StoredParent> | undefined;
  const link = value?.link;
  if (
    link === undefined ||
    !['none', 'up', 'waiting', 'lost'].includes(link.status) ||
    typeof link.bound !== 'boolean' ||
    (link.policy !== 'close' && link.policy !== 'keep') ||
    wireDuration(value?.adoptTimeout) === undefined ||
    !isPath(value?.path)
  ) {
    return undefined;
  }
  return {
    link,
    adoptTimeout: wireDuration(value?.adoptTimeout) ?? DEFAULT_ADOPT_TIMEOUT,
    path: value?.path ?? []
  };
}

function writeParent(store: Store, value: StoredParent | undefined): void {
  write(store, 'parent', value);
}

/** At most this many kept children per window (finding 3). */
const MAX_KEPT = 64;

function readKept(store: Store): KeptChild[] {
  const value = read(store, 'kept');
  if (!Array.isArray(value)) return [];
  return value.filter(
    (k): k is KeptChild =>
      typeof k === 'object' &&
      k !== null &&
      isId((k as KeptChild).windowId) &&
      isString((k as KeptChild).origin) &&
      isString((k as KeptChild).url) &&
      ((k as KeptChild).lifetime === 'bound' ||
        (k as KeptChild).lifetime === 'detached') &&
      wireDuration((k as KeptChild).adoptTimeout) !== undefined
  );
}

function writeKept(store: Store, kept: readonly KeptChild[]): void {
  write(store, 'kept', kept.length === 0 ? undefined : kept.slice(-MAX_KEPT));
}
