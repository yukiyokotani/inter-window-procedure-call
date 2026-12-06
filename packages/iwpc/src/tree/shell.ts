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
import { IwpcHandshakeError } from '../errors';
import type { Peer, PeerHandle, PeerTreeApi, TreeLink } from '../peer';
import { createEpoch } from '../wire';
import type { JsonRpcParams } from '../wire';
import { PageLock, pageLockName, watchPageLock } from './lock';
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
}

interface ParentEdge {
  readonly handle: PeerHandle<ContractDefinition>;
  /** The goodbye the parent's page left on this session (model `note`). */
  note: 'none' | 'gone' | 'ending';
  /** Its current session carried a `link` (model: the edge is up). */
  up: boolean;
  readonly linked: () => void;
  /** Stops waiting for the parent page's Web Lock (layer 2). */
  stopLock: () => void;
}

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
}

type Wire =
  | (TreeMessage & {
      readonly from?: readonly WindowId[];
      readonly timeout?: number;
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
    }
  | {
      readonly op: 'hello';
      readonly windowId: WindowId;
      /** The child page's Web Lock, when it holds one. */
      readonly lock?: string | undefined;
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
  #windowId: WindowId;
  #state: TreeState;
  /** Parent's path when linked (root first, without this window). */
  #parentPath: readonly WindowId[] = [];
  #adoptTimeout = DEFAULT_ADOPT_TIMEOUT;
  #parent: ParentEdge | undefined;
  readonly #children = new Map<ChildKey, ChildEdge>();
  #nextChild = 1;
  #nextRequest = 1;
  readonly #own = new Map<RequestId, (result: CloseResult) => void>();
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
  readonly #queries = new Map<string, (node: WindowNode) => void>();
  readonly #closeMe = new Map<string, (result: CloseResult) => void>();
  /** `Iwpc.closeWindow()` on a root: this window stands in for its own parent. */
  #virtual:
    | {
        readonly req: RequestId;
        readonly prev: ParentLink | null;
        readonly resolve: (result: CloseResult) => void;
      }
    | undefined;
  readonly #queue: TreeEvent[] = [];
  #running = false;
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
    this.#windowId = readWindowId(config.host);
    this.#lock = new PageLock(config.host);
    // Obligation 4: a page that was a child resumes the edge as its last
    // page left it (a reload); a new tab has nothing stored.
    const stored = readParent(config.host);
    if (stored === undefined) {
      this.#state = initialTreeState();
    } else {
      this.#parentPath = stored.path;
      this.#adoptTimeout = stored.adoptTimeout;
      const [state, effects] = resumedTreeState(stored.link);
      this.#state = state;
      this.#run(effects);
      // Bound to a parent that is gone: this page ends at once, once
      // `createIwpc` has returned.
      if (this.#ending) queueMicrotask(() => this.#config.endPage());
    }
    for (const guard of config.onCloseRequest === undefined
      ? []
      : [config.onCloseRequest]) {
      this.#guards.add(guard);
    }
  }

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
    const timeout = options.timeout ?? DEFAULT_TREE_TIMEOUT;
    const children = await Promise.all(
      [...this.#children.values()].map((edge) =>
        this.#queryChild(edge, timeout)
      )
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
    const parent = this.#state.parent;
    if (parent?.status === 'up' && this.#parent !== undefined) {
      const id = createEpoch();
      return new Promise((resolve) => {
        this.#closeMe.set(id, resolve);
        this.#send(this.#parent?.handle.tree, {
          op: 'closeMe',
          id,
          force: options.force === true,
          ...(options.timeout === undefined ? {} : { timeout: options.timeout })
        });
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
    return new Promise((resolve) => {
      this.#virtual = { req, prev: parent, resolve };
      this.#state = {
        ...this.#state,
        parent: { status: 'up', bound: false, policy: 'close' }
      };
      this.#extras.set(req, {
        from: this.path,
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
      stopLock: () => {}
    };
    this.#children.set(key, edge);
    // Obligations 1 and 2: the edge follows the peer's sessions, and the
    // tree reads only the current session's `$/tree` messages.
    handle.tree.listen({
      session: (up) => {
        if (up) {
          // The child learns its binding first; then the model's Open /
          // Readopt (its rejoin messages follow on the same session).
          handle.tree.send({
            op: 'link',
            bound: options.lifetime === 'bound',
            policy: options.policy,
            adoptTimeout: options.adoptTimeout,
            path: this.path,
            lock: this.#lock.name
          } as unknown as JsonRpcParams);
          this.#fire({
            type: 'childLinked',
            child: key,
            bound: options.lifetime === 'bound'
          });
        } else {
          edge.ready = false;
          edge.stopLock();
          this.#fire({ type: 'childEnded', child: key });
          this.#forcedTargetEnded(edge);
        }
        this.#childrenChanged();
      },
      message: (params) => {
        if (parseWire(params) === undefined) return false;
        this.#fromChild(edge, params);
        return true;
      }
    });
    handle.peer.onStateChange((state, reason) => {
      if (state !== 'closed') return;
      edge.stopLock();
      hello.reject(
        new IwpcHandshakeError(
          'The window closed before it joined the window tree'
        )
      );
      if (reason === 'windowClosed') {
        this.#forget(edge);
        // The window is gone for good: a forced close of it is done.
        this.#forcedGiveUpNow(edge);
      }
      this.#children.delete(key);
      this.#childrenChanged();
    });
    return {
      api: {
        windowId: () => edge.windowId,
        lifetime: () => options.lifetime,
        closeWindow: (closeOptions) =>
          this.#closeChild(edge, closeOptions ?? {})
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
      linked: linked.resolve,
      stopLock: () => {}
    };
    this.#parent = edge;
    // Obligation 1: once per linked session, whether the session ends or
    // the peer closes first.
    const ended = (): void => {
      edge.stopLock();
      if (this.#parent !== edge || !edge.up) return;
      edge.up = false;
      if (this.#frozen) {
        // This page froze, its parent did not end: `resume()` decides.
        edge.note = 'none';
        this.#frozeLinked = true;
        return;
      }
      const goodbye = edge.note;
      edge.note = 'none';
      for (const [id, resolve] of this.#closeMe) {
        this.#closeMe.delete(id);
        resolve({ closed: false, reason: 'gone' });
      }
      this.#fire({ type: 'parentEnded', goodbye });
    };
    handle.tree.listen({
      session: (up) => {
        // Linked when the parent's `link` arrives.
        if (!up) ended();
      },
      message: (params) => {
        if (parseWire(params) === undefined) return false;
        if (this.#parent === edge) this.#fromParent(edge, params);
        return true;
      }
    });
    handle.peer.onStateChange((state) => {
      if (state !== 'closed') return;
      linked.reject(
        new IwpcHandshakeError(
          'The parent closed the connection before it linked this window'
        )
      );
      ended();
      if (this.#parent !== edge) return;
      this.#parent = undefined;
      // Policy `keep`: connect to the parent's next page while waiting.
      if (this.#state.parent?.status === 'waiting' && !this.#disposed) {
        this.#config.reconnectParent();
      }
    });
    return {
      api: {
        windowId: () => this.#parentPath[this.#parentPath.length - 1],
        lifetime: () => {
          const link = this.#state.parent;
          return link === null ? undefined : link.bound ? 'bound' : 'detached';
        },
        closeWindow: () =>
          Promise.reject(
            new TypeError(
              'closeWindow(): only the parent of a window can close it'
            )
          )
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

  /** The children this tab kept across its reload (policy `keep`), not adopted yet. */
  keptChildren(): readonly KeptChild[] {
    const adopted = new Set(
      [...this.#children.values()].map((edge) => edge.windowId)
    );
    return readKept(this.#config.host).filter((k) => !adopted.has(k.windowId));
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
      this.#config.host,
      readKept(this.#config.host).filter((k) => k.windowId !== windowId)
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
  }

  /**
   * `pagehide` with `persisted`: the page goes into the back/forward cache
   * and its sessions end. The tree takes no step for the session to the
   * parent: a frozen page runs none.
   */
  suspend(): void {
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
    const link = this.#state.parent;
    if (!this.#frozeLinked || link === null || this.#disposed) return;
    this.#frozeLinked = false;
    for (const [id, resolve] of this.#closeMe) {
      this.#closeMe.delete(id);
      resolve({ closed: false, reason: 'gone' });
    }
    const [state, effects] = resumedTreeState(link);
    this.#state = state;
    this.#run(effects);
    this.#afterStep();
    if (this.#ending) this.#config.endPage();
  }

  dispose(): void {
    this.#disposed = true;
    this.#lock.release();
    for (const edge of this.#children.values()) edge.stopLock();
    this.#parent?.stopLock();
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    for (const controller of this.#asks.values()) controller.abort();
    this.#asks.clear();
    for (const edge of this.#children.values())
      edge.handle.tree.listen(undefined);
    this.#parent?.handle.tree.listen(undefined);
  }

  /**
   * Waits for the other page's Web Lock on the current session: when it is
   * granted, that page ended, and the session ends as noticed lost.
   */
  #watchLock(link: TreeLink, name: string | undefined): () => void {
    if (name === undefined) return () => {};
    const noticeEnd = link.noticeEnd();
    if (noticeEnd === undefined) return () => {};
    return watchPageLock(this.#config.host, name, noticeEnd);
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
          this.#dropChild(effect.child);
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
    if (this.#virtual === undefined)
      writeParent(this.#config.host, this.#stored());
    for (const req of [...this.#extras.keys()]) {
      if (
        this.#state.parts[req] === undefined &&
        this.#state.own[req] === undefined &&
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
      if (edge.ready)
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
    if (virtual !== undefined && message.req === virtual.req) {
      // This window stands in for its own parent (the model's origin).
      queueMicrotask(() => this.#virtualOrigin(message));
      return;
    }
    const extras: Record<string, unknown> = {};
    if (message.op === 'no')
      extras['by'] = this.#refusedBy.get(message.req) ?? this.path;
    this.#send(this.#parent?.handle.tree, { ...message, ...extras } as Wire);
  }

  #sendDown(child: ChildKey, message: TreeMessage): void {
    const extras = this.#extras.get(message.req);
    const wire: Record<string, unknown> = { ...message };
    if (message.op === 'ask' || message.op === 'close') {
      wire['from'] = extras?.from ?? this.path;
      if (extras?.timeout !== undefined) wire['timeout'] = extras.timeout;
    }
    this.#send(this.#children.get(child)?.handle.tree, wire as unknown as Wire);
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
    const timeout =
      extras?.timeout ??
      this.#config.closeRequestTimeout ??
      DEFAULT_CLOSE_REQUEST_TIMEOUT;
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
      timer = setTimeout(() => resolve(false), timeout);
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
    // This window is closing: its own `closeWindow()` is done.
    for (const [id, resolve] of this.#closeMe) {
      this.#closeMe.delete(id);
      resolve({ closed: true });
    }
  }

  /** Obligation 9: a child that reported `closed` is dropped, its calls rejected. */
  #dropChild(key: ChildKey): void {
    const edge = this.#children.get(key);
    if (edge === undefined) return;
    this.#forget(edge);
    // A child that could not close itself (an iframe, a window not opened
    // by script) is closed or removed by its parent.
    try {
      edge.options.discard?.();
    } catch {
      // A window this page may not close: its peer still ends below.
    }
    edge.handle.gone('windowClosed');
  }

  #settle(req: RequestId, result: CoreResult): void {
    const resolve = this.#own.get(req);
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
    const ms =
      timer.kind === 'adopt'
        ? this.#adoptTimeout
        : (this.#edgeOf(timer.req)?.options.adoptTimeout ??
          DEFAULT_ADOPT_TIMEOUT);
    this.#timers.set(
      key,
      setTimeout(() => {
        this.#timers.delete(key);
        this.#fire({ type: 'timer', timer });
      }, ms)
    );
  }

  #clearTimer(timer: TreeTimer): void {
    const key = timerKey(timer);
    const handle = this.#timers.get(key);
    if (handle !== undefined) clearTimeout(handle);
    this.#timers.delete(key);
  }

  #edgeOf(req: RequestId): ChildEdge | undefined {
    const target = this.#state.own[req]?.target;
    return target === undefined ? undefined : this.#children.get(target);
  }

  // -------------------------------------------------------------------------
  // Messages

  #fromParent(edge: ParentEdge, params: JsonRpcParams | undefined): void {
    const wire = parseWire(params);
    if (wire === undefined) return;
    switch (wire.op) {
      case 'link': {
        this.#parentPath = wire.path;
        this.#adoptTimeout = wire.adoptTimeout;
        edge.up = true;
        this.#fire({
          type: 'parentLinked',
          bound: wire.bound,
          policy: wire.policy
        });
        edge.linked();
        edge.handle.tree.send({
          op: 'hello',
          windowId: this.#windowId,
          lock: this.#lock.name
        } as unknown as JsonRpcParams);
        // Obligation 1: noticing the parent page's end (layer 2).
        edge.stopLock();
        edge.stopLock = this.#watchLock(edge.handle.tree, wire.lock);
        return;
      }
      case 'bye':
        edge.note = wire.gone ? 'gone' : 'ending';
        return;
      case 'path':
        if (!edge.up) return;
        this.#parentPath = wire.path;
        this.#pathChanged();
        return;
      case 'query':
        void this.tree({ timeout: wire.timeout * 0.8 }).then((node) =>
          edge.handle.tree.send({
            op: 'reply',
            id: wire.id,
            node
          } as unknown as JsonRpcParams)
        );
        return;
      case 'closeMeResult':
        this.#closeMe.get(wire.id)?.(wire.result);
        this.#closeMe.delete(wire.id);
        return;
      case 'ask':
      case 'close':
        if (!this.#extras.has(wire.req)) {
          this.#extras.set(wire.req, {
            from: wire.from ?? [],
            ...(wire.timeout === undefined ? {} : { timeout: wire.timeout })
          });
        }
        this.#fire({ type: 'received', from: 'parent', message: model(wire) });
        return;
      case 'release':
        this.#fire({ type: 'received', from: 'parent', message: model(wire) });
        return;
      default:
        return;
    }
  }

  #fromChild(edge: ChildEdge, params: JsonRpcParams | undefined): void {
    const wire = parseWire(params);
    if (wire === undefined) return;
    switch (wire.op) {
      case 'hello':
        edge.windowId = wire.windowId;
        edge.ready = true;
        // Obligation 1: noticing the child page's end (layer 2).
        edge.stopLock();
        edge.stopLock = this.#watchLock(edge.handle.tree, wire.lock);
        edge.hello();
        if (edge.options.keep !== undefined) this.#remember(edge);
        this.#childrenChanged();
        return;
      case 'reply':
        this.#queries.get(wire.id)?.(wire.node);
        return;
      case 'closeMe':
        void this.#closeChild(edge, {
          force: wire.force,
          ...(wire.timeout === undefined ? {} : { timeout: wire.timeout })
        }).then((result) =>
          edge.handle.tree.send({
            op: 'closeMeResult',
            id: wire.id,
            result
          } as unknown as JsonRpcParams)
        );
        return;
      case 'no':
        if (wire.by !== undefined && !this.#refusedBy.has(wire.req)) {
          this.#refusedBy.set(wire.req, wire.by);
        }
        this.#fire({
          type: 'received',
          from: 'child',
          child: edge.key,
          message: model(wire)
        });
        return;
      case 'yes':
      case 'closed':
        this.#fire({
          type: 'received',
          from: 'child',
          child: edge.key,
          message: model(wire)
        });
        return;
      default:
        return;
    }
  }

  #closeChild(
    edge: ChildEdge,
    options: CloseWindowOptions
  ): Promise<CloseResult> {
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
    return new Promise((resolve) => {
      this.#own.set(req, resolve);
      this.#extras.set(req, {
        from: this.path,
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
    if (!edge.ready) {
      return Promise.resolve({
        windowId: edge.windowId,
        lifetime,
        state: 'reconnecting',
        children: []
      });
    }
    const id = createEpoch();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.#queries.delete(id);
        resolve({
          windowId: edge.windowId,
          lifetime,
          state: 'unresponsive',
          children: []
        });
      }, timeout);
      this.#queries.set(id, (node) => {
        clearTimeout(timer);
        this.#queries.delete(id);
        resolve({ ...node, lifetime });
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
      if (!edge.ready || edge.windowId === undefined) continue;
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
    const kept = readKept(this.#config.host).filter(
      (k) => k.windowId !== windowId
    );
    kept.push({
      ...keep,
      windowId,
      lifetime: edge.options.lifetime,
      adoptTimeout: edge.options.adoptTimeout
    });
    writeKept(this.#config.host, kept);
  }

  #forget(edge: ChildEdge): void {
    if (edge.windowId === undefined || edge.options.keep === undefined) return;
    const windowId = edge.windowId;
    writeKept(
      this.#config.host,
      readKept(this.#config.host).filter((k) => k.windowId !== windowId)
    );
  }
}

/**
 * Obligation 8: a request id is unique across windows (it starts with the
 * asking window's id) and never an array-index string (it has a `:`), so
 * `own` and `parts` keep the order requests arrived in.
 */
export function requestId(windowId: WindowId, n: number): RequestId {
  return `${windowId}:${n}`;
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

const isString = (x: unknown): x is string => typeof x === 'string';
const isPath = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.every(isString);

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
      if (!isString(p['req'])) return undefined;
      if (op === 'close' && typeof p['forced'] !== 'boolean') return undefined;
      const from = p['from'];
      const by = p['by'];
      const timeout = p['timeout'];
      return {
        op,
        req: p['req'],
        ...(op === 'close' ? { forced: p['forced'] as boolean } : {}),
        ...(isPath(from) ? { from } : {}),
        ...(isPath(by) ? { by } : {}),
        ...(typeof timeout === 'number' && timeout >= 0 ? { timeout } : {})
      } as Wire;
    }
    case 'link': {
      const { bound, policy, adoptTimeout, path } = p;
      if (
        typeof bound !== 'boolean' ||
        (policy !== 'close' && policy !== 'keep') ||
        typeof adoptTimeout !== 'number' ||
        !isPath(path)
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
        ...(lock === undefined ? {} : { lock })
      };
    }
    case 'hello': {
      if (!isString(p['windowId'])) return undefined;
      const lock = pageLockName(p['lock']);
      return {
        op,
        windowId: p['windowId'],
        ...(lock === undefined ? {} : { lock })
      };
    }
    case 'bye':
      return { op, gone: p['gone'] === true };
    case 'path':
      return isPath(p['path']) ? { op, path: p['path'] } : undefined;
    case 'query':
      return isString(p['id']) && typeof p['timeout'] === 'number'
        ? { op, id: p['id'], timeout: p['timeout'] }
        : undefined;
    case 'reply':
      return isString(p['id']) && isNode(p['node'])
        ? { op, id: p['id'], node: p['node'] }
        : undefined;
    case 'closeMe':
      return isString(p['id'])
        ? {
            op,
            id: p['id'],
            force: p['force'] === true,
            ...(typeof p['timeout'] === 'number'
              ? { timeout: p['timeout'] }
              : {})
          }
        : undefined;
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
  return r['reason'] === 'reloaded' || r['reason'] === 'gone';
}

function timerKey(timer: TreeTimer): string {
  return timer.kind === 'adopt' ? 'adopt' : `giveUp:${timer.req}`;
}

// ---------------------------------------------------------------------------
// sessionStorage (obligation 4). Every access may throw (opaque origins,
// storage disabled): the tree then works for this page only.

function storage(host: Window): Storage | undefined {
  try {
    return host.sessionStorage;
  } catch {
    return undefined;
  }
}

function read(host: Window, key: string): unknown {
  try {
    const raw = storage(host)?.getItem(STORAGE + key);
    return raw === null || raw === undefined
      ? undefined
      : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

function write(host: Window, key: string, value: unknown): void {
  try {
    const store = storage(host);
    if (value === undefined) store?.removeItem(STORAGE + key);
    else store?.setItem(STORAGE + key, JSON.stringify(value));
  } catch {
    // Not persisted: a reload starts this window as a new one.
  }
}

function readWindowId(host: Window): WindowId {
  const stored = read(host, 'windowId');
  if (isString(stored) && stored !== '') return stored;
  const id = createEpoch();
  write(host, 'windowId', id);
  return id;
}

/** A duplicated tab copied this tab's storage: start it as a new window. */
export function forgetWindow(host: Window): void {
  write(host, 'windowId', undefined);
  write(host, 'parent', undefined);
  write(host, 'kept', undefined);
}

function readParent(host: Window): StoredParent | undefined {
  const value = read(host, 'parent') as Partial<StoredParent> | undefined;
  const link = value?.link;
  if (
    link === undefined ||
    !['none', 'up', 'waiting', 'lost'].includes(link.status) ||
    typeof link.bound !== 'boolean' ||
    (link.policy !== 'close' && link.policy !== 'keep') ||
    typeof value?.adoptTimeout !== 'number' ||
    !isPath(value.path)
  ) {
    return undefined;
  }
  return { link, adoptTimeout: value.adoptTimeout, path: value.path };
}

function writeParent(host: Window, value: StoredParent | undefined): void {
  write(host, 'parent', value);
}

function readKept(host: Window): KeptChild[] {
  const value = read(host, 'kept');
  if (!Array.isArray(value)) return [];
  return value.filter(
    (k): k is KeptChild =>
      typeof k === 'object' &&
      k !== null &&
      isString((k as KeptChild).windowId) &&
      isString((k as KeptChild).origin) &&
      isString((k as KeptChild).url) &&
      ((k as KeptChild).lifetime === 'bound' ||
        (k as KeptChild).lifetime === 'detached') &&
      typeof (k as KeptChild).adoptTimeout === 'number'
  );
}

function writeKept(host: Window, kept: readonly KeptChild[]): void {
  write(host, 'kept', kept.length === 0 ? undefined : kept);
}
