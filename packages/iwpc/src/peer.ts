import type { Handshake, SessionOffer } from './connect/types';
import type {
  CallApi,
  CallerPeer,
  ContractDefinition,
  HandlerContext,
  Implementation,
  NotifyApi,
  ValidationIssue
} from './contract';
import { validate } from './contract';
import { initialState, step, timerKey, currentTransport } from './core';
import type {
  CallOutcome,
  CallRef,
  ClosedReason,
  HandlerOutcome,
  HandlerRef,
  HeartbeatOptions,
  Inbound,
  PeerEffect,
  PeerEvent,
  PeerState,
  PeerStatus,
  ProtocolErrorReason,
  TimerId,
  TransportId
} from './core';
import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcDisposedError,
  IwpcHandshakeError,
  IwpcInvalidResultError,
  IwpcProtocolError,
  IwpcTimeoutError,
  IwpcTransportError,
  errorFromResponse
} from './errors';
import type { IwpcError } from './errors';
import type { Transport } from './transport';
import type {
  CloseResult,
  CloseWindowOptions,
  Lifetime,
  WindowId
} from './tree/types';
import {
  ErrorCode,
  ReservedMethod,
  checkParams,
  createEpoch,
  failure,
  parseMessage
} from './wire';
import type { JsonRpcMessage, JsonRpcParams } from './wire';

/**
 * The imperative shell around the pure `core` state machine: the only code
 * that performs `step`'s effects. It owns the timers, the transports, the
 * call promises and the running handlers, and runs schema validation.
 *
 * The model's proof (`spec/Iwpc.tla`, checked against `step` by
 * `core/model/`) covers `step` composed with an environment that keeps the
 * obligations listed in `core/README.md`. Each is marked below with
 * `Obligation <n>`, at the place that enforces it; `peer.test.ts` has one
 * `describe` per obligation.
 */

// ---------------------------------------------------------------------------
// Public types

export type { HeartbeatOptions, PeerStatus };

/**
 * Why a peer closed: the core's reasons, plus `windowClosed` (the parent saw
 * `childWindow.closed`).
 */
export type CloseReason = ClosedReason | GoneReason;

/**
 * The other end is gone for good: `windowClosed` (the parent saw
 * `childWindow.closed`) or `transportClosed` (a custom transport given to
 * `connect()` closed; it cannot be replaced).
 */
export type GoneReason = 'windowClosed' | 'transportClosed';

export interface CallOptions {
  /** Milliseconds before the call rejects with `IwpcTimeoutError`. */
  readonly timeout?: number | undefined;
  /** Aborting rejects the call with `IwpcAbortError` and sends `$/cancel`. */
  readonly signal?: AbortSignal | undefined;
}

export type StateListener = (state: PeerStatus, reason?: CloseReason) => void;

/**
 * One connection to another window, typed by that window's contract `R`.
 * The object stays the same across reloads of the other window: calls
 * pending at the reload reject with `IwpcConnectionLostError` and the peer
 * reconnects to the new page.
 */
export interface Peer<
  R extends ContractDefinition = ContractDefinition
> extends CallerPeer {
  /** Requests of `R`: `(params?, { timeout, signal }?) => Promise<result>`. */
  readonly call: CallApi<R, CallOptions>;
  /** Notifications of `R`: fire-and-forget, dropped while not connected. */
  readonly notify: NotifyApi<R>;
  readonly state: PeerStatus;
  /** Called on every state change; returns an unsubscribe function. */
  onStateChange(listener: StateListener): () => void;
  /**
   * Sends `$/bye` if connected, rejects pending calls, aborts handlers.
   * Idempotent. On a window-tree peer it first releases the edge: the
   * child becomes a root with its own subtree, nothing closes, and the
   * peer's `windowId` and `lifetime` read `undefined` from then on.
   */
  close(): void;
  /**
   * The other window's id in the window tree, once it said hello; for
   * `parent()` peers, the parent's. `undefined` for `connect()` peers.
   */
  readonly windowId: WindowId | undefined;
  /**
   * `open()` / `attach()` peers: whether the child closes with this window
   * (`'bound'`) or outlives it (`'detached'`). `parent()` peers: this
   * window's own binding to the parent. `undefined` for `connect()` peers.
   */
  readonly lifetime: Lifetime | undefined;
  /**
   * `open()` / `attach()` peers only: asks the child's closing set (the
   * child and its bound descendants) to close, leaves first; any of them
   * may refuse (`onCloseRequest`), and then nothing closes. With
   * `force: true` nothing is asked. Rejects with `TypeError` on other peers.
   */
  closeWindow(options?: CloseWindowOptions): Promise<CloseResult>;
}

/** The window tree's side of a peer (`Peer.windowId`, `lifetime`, `closeWindow`). */
export interface PeerTreeApi {
  windowId(): WindowId | undefined;
  lifetime(): Lifetime | undefined;
  closeWindow(options?: CloseWindowOptions): Promise<CloseResult>;
  /**
   * `peer.close()` on a tree edge: the edge ends before the peer closes
   * (`unlink` goes out before `$/bye`); no window closes (T13). `close`
   * closes the peer once the release has run, even when it was asked for
   * while the tree was taking a step. A release while the session is down
   * keeps the peer until the next session carries it (at most the child's
   * adopt timeout); the tree then closes the peer itself.
   */
  release(close: () => void): void;
}

export interface PeerConfig<R extends ContractDefinition> {
  readonly role: 'parent' | 'child';
  /** The other window's contract. */
  readonly remote: R;
  readonly handshake: Handshake;
  /** What this window serves (shared by all its peers). */
  readonly serve?: Implementation<ContractDefinition> | undefined;
  /** Default call timeout in ms. */
  readonly timeout: number;
  readonly handshakeTimeout: number;
  /** Child: ms between posts of one `$/connect` attempt (R3). */
  readonly connectRetryInterval: number;
  /** Child: `$/connect` attempts per page load; default unlimited. */
  readonly maxAttempts?: number | undefined;
  readonly heartbeat?: HeartbeatOptions | undefined;
  readonly onProtocolError?: ((error: IwpcProtocolError) => void) | undefined;
  /** This peer's epoch (id prefix). Default: a fresh random nonce. */
  readonly epoch?: string | undefined;
  /** Parent: serve only the first child page accepted (R14; sandboxed frames). */
  readonly pin?: boolean | undefined;
  /**
   * Handlers this peer runs at once; a request beyond it is answered with
   * an error (`TooManyRequests`) without running its handler (#82,
   * finding 14). Default `DEFAULT_MAX_CONCURRENT_HANDLERS`.
   */
  readonly maxConcurrentHandlers?: number | undefined;
  /**
   * One session only (`connect()`: its transport cannot be replaced). When
   * that session ends the peer closes at once, reason `bye` if the other
   * side said goodbye and `transportClosed` otherwise; it never reports
   * `reconnecting` (#82, finding 12). In `step` this is the session's end
   * followed by `Dispose`, two model actions.
   */
  readonly singleSession?: boolean | undefined;
}

/** What the rest of the library (not the user) holds for a peer. */
export interface PeerHandle<R extends ContractDefinition> {
  readonly peer: Peer<R>;
  /**
   * Settles on the first `connected` (resolves) or a `closed` before it
   * (rejects with `IwpcHandshakeError`, or `IwpcDisposedError` after
   * `close()`).
   */
  readonly ready: Promise<Peer<R>>;
  /**
   * The other window is gone for good (`childWindow.closed`): the session
   * transport reports closed, then the peer closes with `windowClosed`.
   */
  gone(reason: GoneReason): void;
  /** Stop for `pagehide` / `dispose` (the model's reload: `$/bye` if connected). */
  close(): void;
  /**
   * `pagehide` with `persisted` (obligation 7): the page goes into the
   * back/forward cache. A connected peer says `$/bye` with `suspended` and
   * ends its session; a handshaking child stops (R13).
   */
  suspend(): void;
  /** `pageshow` with `persisted`: a suspended child starts a new attempt (R13). */
  resume(): void;
  /**
   * Another `Peer` for the same connection, typed and validated by
   * `remote`, whose calls default to `timeout` (or the peer's). State,
   * listeners and `close()` are the connection's (#82, finding 5).
   */
  facade<C extends ContractDefinition>(remote: C, timeout?: number): Peer<C>;
  /** The window tree's use of this peer's sessions (`src/tree`). */
  readonly tree: TreeLink;
  /** Gives the peer its tree properties (set once, by `createIwpc`). */
  setTreeApi(api: PeerTreeApi): void;
}

/**
 * What the window tree sees of a peer: its sessions start and end, and the
 * `$/tree` messages on the current one, in order (E1 of `WindowTree.tla`).
 */
export interface TreeLink {
  /** Sends a `$/tree` message on the current session; dropped when there is none. */
  send(params: JsonRpcParams): void;
  /** One listener: session up / down, and `$/tree` messages on it. */
  listen(listener: TreeLinkListener | undefined): void;
  /**
   * For the current session: a function that ends it as noticed lost (the
   * other page's Web Lock was released), and does nothing once that
   * session is over. `undefined` when no session is up.
   */
  noticeEnd(): (() => void) | undefined;
}

export interface TreeLinkListener {
  /** A session started (`true`) or ended (`false`). */
  session(up: boolean): void;
  /** `false`: the message is malformed (reported as `invalidTree`). */
  message(params: JsonRpcParams | undefined): boolean;
}

/**
 * A peer that sends requests faster than its handlers finish is refused
 * past this many at once: without a bound, a hostile window could make
 * this one start any number of handlers.
 */
export const DEFAULT_MAX_CONCURRENT_HANDLERS = 10_000;

/** The longest delay `setTimeout` honours (larger values fire at once). */
const MAX_DELAY = 2_147_483_647;

/**
 * A duration option: a positive number of milliseconds (`Infinity` waits
 * as long as a timer can). `NaN`, zero or a negative value would make
 * every timer fire at once (#82, finding 17).
 */
export function checkDuration(value: unknown, name: string): void {
  if (value === undefined) return;
  if (typeof value !== 'number' || !(value > 0)) {
    throw new RangeError(
      `'${name}' must be a positive number of milliseconds, got ${typeof value === 'number' ? String(value) : typeof value}`
    );
  }
}

/**
 * The heartbeat timeout runs from the session start and from every valid
 * answer, while a ping goes out every `interval`: a timeout not longer than
 * the interval would end healthy sessions.
 */
export function checkHeartbeat(heartbeat: HeartbeatOptions | undefined): void {
  if (heartbeat === undefined) return;
  if (
    typeof heartbeat !== 'object' ||
    heartbeat === null ||
    !(heartbeat.interval > 0) ||
    !(heartbeat.timeout > heartbeat.interval)
  ) {
    throw new RangeError(
      'heartbeat.timeout must exceed heartbeat.interval, and both must be positive'
    );
  }
}

export function createPeer<R extends ContractDefinition>(
  config: PeerConfig<R>
): PeerHandle<R> {
  const shell = new PeerShell(config);
  return {
    peer: shell.peer,
    ready: shell.ready,
    gone: (reason) => shell.gone(reason),
    facade: (remote, timeout) => shell.facade(remote, timeout),
    close: () => shell.dispose(),
    suspend: () => shell.feedLifecycle('suspend'),
    resume: () => shell.feedLifecycle('resume'),
    tree: {
      send: (params) => shell.treeSend(params),
      listen: (listener) => shell.treeListen(listener),
      noticeEnd: () => shell.treeNoticeEnd()
    },
    setTreeApi: (api) => shell.setTreeApi(api)
  };
}

// ---------------------------------------------------------------------------
// Internals

interface PendingCallEntry {
  readonly method: string;
  /** The contract of the facade that made the call: its result schema. */
  readonly remote: ContractDefinition;
  readonly timeout: number;
  /** `Date.now()` when the call was made: its deadline is `started + timeout`. */
  readonly started: number;
  readonly signal: AbortSignal | undefined;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: unknown) => void;
  cleanup: () => void;
  sendError?: unknown;
}

interface HandlerEntry {
  readonly method: string;
  readonly controller: AbortController;
  /** `handlerSettled` was fed (exactly once, obligation 4). */
  reported: boolean;
}

interface OpenTransport {
  readonly transport: Transport;
  /** Aborted when this session ends: the signal notification handlers get. */
  readonly session: AbortController;
}

class PeerShell<R extends ContractDefinition> {
  readonly peer: Peer<R>;
  readonly ready: Promise<Peer<R>>;

  readonly #config: PeerConfig<R>;
  #state: PeerState;
  #status: PeerStatus = 'connecting';
  /** The `dispose` event fed by `gone()`, and why: its close reports that reason. */
  #goneDispose: { event: PeerEvent; reason: CloseReason } | undefined;

  // Obligation 1: one event at a time. Events fed while a step's effects
  // run (re-entrant calls from listeners, transports closing synchronously,
  // handler reports) wait here until the current step is done.
  readonly #queue: PeerEvent[] = [];
  #running = false;

  readonly #transports = new Map<TransportId, OpenTransport>();
  readonly #offers = new Map<TransportId, SessionOffer>();
  #nextOffer = 1;
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** The `$/ping` last sent and when (`Date.now()`), for the heartbeat grace. */
  #pingSent: { readonly id: unknown; readonly at: number } | undefined;
  /** The heartbeat timeout already waited once for a late wake-up (#36). */
  #heartbeatWaited = false;
  /** The heartbeat timeout of this period has waited for a tick that had not run. */
  #heartbeatIdleWaited = false;
  readonly #calls = new Map<CallRef, PendingCallEntry>();
  /** Results being validated: each ends its call with this error on close. */
  readonly #validating = new Set<(error: unknown) => void>();
  #nextCall = 1;
  readonly #handlers = new Map<HandlerRef, HandlerEntry>();
  readonly #listeners = new Set<StateListener>();
  #treeApi: PeerTreeApi | undefined;

  /** The window tree's listener, and the session it last heard of. */
  #tree: TreeLinkListener | undefined;
  #treeSession: TransportId | null = null;

  #resolveReady: (peer: Peer<R>) => void = () => {};
  #rejectReady: (error: unknown) => void = () => {};
  #readySettled = false;

  constructor(config: PeerConfig<R>) {
    checkHeartbeat(config.heartbeat);
    checkDuration(config.timeout, 'timeout');
    checkDuration(config.handshakeTimeout, 'handshakeTimeout');
    this.#config = config;
    this.peer = this.#makePeer(config.remote, config.timeout);
    this.ready = new Promise<Peer<R>>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    // Nobody may await `ready` (e.g. `connect()` callers who ignore it).
    this.ready.catch(() => {});

    const common = {
      epoch: config.epoch ?? createEpoch(),
      handshakeTimeout: config.handshakeTimeout,
      heartbeat: config.heartbeat
    };
    const [state, effects] =
      config.role === 'parent'
        ? initialState({
            ...common,
            role: 'parent',
            pin: config.pin === true
          })
        : initialState({
            ...common,
            role: 'child',
            connectRetryInterval: config.connectRetryInterval,
            maxAttempts: config.maxAttempts
          });
    this.#state = state;
    config.handshake.start((data, offer) => this.#onHandshake(data, offer));
    this.#running = true;
    try {
      for (const effect of effects) this.#execute(effect, undefined);
    } finally {
      this.#running = false;
    }
    this.#drain();
  }

  // -------------------------------------------------------------------------
  // Feeding events

  #feed(event: PeerEvent): void {
    this.#queue.push(event);
    this.#drain();
  }

  #drain(): void {
    if (this.#running) return; // Obligation 1: the running step finishes first.
    this.#running = true;
    try {
      for (
        let event = this.#queue.shift();
        event !== undefined;
        event = this.#queue.shift()
      ) {
        const [state, effects] = step(this.#state, event);
        this.#state = state;
        // Obligation 1: every effect of this step, in order, before the
        // next event is taken from the queue.
        for (const effect of effects) this.#execute(effect, event);
        this.#noticeSession();
        if (event.type === 'handshakeReceived' && event.offered !== undefined) {
          // Obligation 5: an offer `step` did not open in this step is
          // forgotten without closing it.
          this.#offers.delete(event.offered);
        }
      }
    } finally {
      this.#running = false;
    }
  }

  // -------------------------------------------------------------------------
  // Inputs from the world

  /** A raw message on the handshake path. */
  #onHandshake(data: unknown, offer: SessionOffer | undefined): void {
    if (this.#status === 'closed') return;
    let offered: TransportId | undefined;
    if (offer !== undefined) {
      offered = this.#nextOffer++;
      this.#offers.set(offered, offer);
    }
    this.#feed({
      type: 'handshakeReceived',
      inbound: toInbound(data),
      offered
    });
  }

  #register(id: TransportId, transport: Transport): void {
    const session = new AbortController();
    this.#transports.set(id, { transport, session });
    // Obligation 2: every message and close of this transport is fed with
    // its id, also after `step` has left it (it drops them, R2).
    transport.onMessage((data) =>
      this.#feed({ type: 'received', transport: id, inbound: toInbound(data) })
    );
    transport.onClose(() =>
      this.#feed({ type: 'transportClosed', transport: id })
    );
  }

  // -------------------------------------------------------------------------
  // Effects

  #execute(effect: PeerEffect, cause: PeerEvent | undefined): void {
    switch (effect.type) {
      case 'send': {
        const message = effect.message;
        if (
          'method' in message &&
          message.method === ReservedMethod.Ping &&
          'id' in message
        ) {
          this.#pingSent = { id: message.id, at: Date.now() };
        }
        this.#send(effect.transport, message, cause);
        return;
      }
      case 'sendHandshake': {
        const session =
          effect.transport === undefined
            ? undefined
            : this.#transports.get(effect.transport)?.transport;
        try {
          this.#config.handshake.post(effect.message, session);
        } catch {
          // The handshake path is lossy in the model (`ConnectLost`,
          // `LoseResult`). A parent is connected only once the child's
          // `$/ready` arrives (R20), so a result lost here leaves it
          // waiting, not connected to nobody; retries and the handshake
          // timeouts cover the rest (#82, finding 4).
        }
        return;
      }
      case 'openTransport':
        this.#openTransport(effect.transport, effect.connectId);
        return;
      case 'closeTransport': {
        const open = this.#transports.get(effect.transport);
        if (open === undefined) return; // idempotent
        this.#transports.delete(effect.transport);
        open.session.abort();
        // May fire `onClose` synchronously: that `transportClosed` waits in
        // the queue and `step` drops it (not the current transport). A
        // transport whose close() throws must not stop the effects after
        // it (the `stateChanged` that tells everyone the peer closed): its
        // error is rethrown asynchronously, as a listener's is (#46).
        try {
          open.transport.close();
        } catch (error) {
          rethrow(error);
        }
        return;
      }
      case 'armTimer':
        // `step` arms the heartbeat timeout at the session start and on
        // every valid answer: a new period, with its own grace.
        if (effect.timer.kind === 'heartbeatTimeout') {
          this.#heartbeatWaited = false;
          this.#heartbeatIdleWaited = false;
        }
        this.#armTimer(effect.timer, effect.ms);
        return;
      case 'clearTimer':
        this.#clearTimer(effect.timer);
        return;
      case 'settle':
        this.#settle(effect.ref, effect.outcome);
        return;
      case 'startHandler':
        this.#startHandler(effect.handler, effect.method, effect.params);
        return;
      case 'abortHandler':
        this.#abortHandler(effect.handler);
        return;
      case 'deliverNotification':
        this.#deliverNotification(effect.method, effect.params);
        return;
      case 'deliverTree':
        // `step` delivers only from the current session (E1). The tree
        // heard of that session's start after the step that opened it.
        try {
          // Not silently dropped (#82, finding 21): a peer outside the tree
          // (`connect()`) or a message the tree cannot read is reported.
          if (this.#tree?.message(effect.params) !== true) {
            this.#reportProtocolError(
              new IwpcProtocolError(
                'invalidTree',
                protocolMessage('invalidTree'),
                { method: ReservedMethod.Tree }
              )
            );
          }
        } catch (error) {
          rethrow(error);
        }
        return;
      case 'protocolError':
        this.#reportProtocolError(
          new IwpcProtocolError(
            effect.reason,
            protocolMessage(effect.reason),
            effect.detail
          )
        );
        return;
      case 'stateChanged': {
        if (this.#config.singleSession === true) {
          // One session only: its end closes the peer (finding 12).
          const ended = endOfSingleSession(cause);
          if (effect.status === 'reconnecting') {
            this.#status = 'reconnecting';
            // Already closing: the transport reported closed while the
            // session ended (a `closeTransport` effect of this step).
            if (this.#goneDispose !== undefined) return;
            const dispose: PeerEvent = { type: 'dispose' };
            this.#goneDispose = { event: dispose, reason: ended };
            this.#feed(dispose);
            return;
          }
          if (
            effect.status === 'closed' &&
            effect.reason === 'attemptsExhausted'
          ) {
            this.#stateChanged('closed', ended);
            return;
          }
        }
        this.#stateChanged(
          effect.status,
          this.#goneDispose !== undefined && cause === this.#goneDispose.event
            ? this.#goneDispose.reason
            : effect.reason
        );
        return;
      }
    }
  }

  #openTransport(id: TransportId, connectId: string | number): void {
    if (this.#config.role === 'child') {
      // Child: start using the transport offered with this result.
      const offer = this.#offers.get(id);
      if (offer === undefined) return;
      this.#offers.delete(id);
      this.#register(id, offer.open());
      return;
    }
    // Parent: a new session transport per accepted `$/connect` (R1). The
    // previous one was closed by the `closeTransport` before this (R8).
    const handshake = this.#config.handshake;
    if (handshake.createSession === undefined) return;
    this.#register(id, handshake.createSession(connectId));
  }

  #send(
    id: TransportId,
    message: JsonRpcMessage,
    cause: PeerEvent | undefined
  ): void {
    const open = this.#transports.get(id);
    if (open === undefined) return; // closed: the message is lost
    try {
      open.transport.send(message);
    } catch (error) {
      // Obligation 5: a send that throws because the transport closed is
      // ignored; its `transportClosed` ends the session.
      if (open.transport.closed) return;
      // Obligation 6: a call whose request cannot be sent rejects
      // (`sendFailed`, IwpcTransportError).
      if (cause?.type === 'call') {
        const entry = this.#calls.get(cause.ref);
        if (entry !== undefined) entry.sendError = error;
        this.#feed({ type: 'sendFailed', ref: cause.ref });
        return;
      }
      if (cause?.type === 'notify') {
        this.#reportProtocolError(
          new IwpcProtocolError(
            'unsendable',
            `Notification '${cause.method}' could not be sent`,
            undefined,
            { cause: error }
          )
        );
      }
      // Obligation 6: a handler's result that cannot be sent (it cannot
      // be cloned) is answered as a failure instead, so the call still gets
      // its one response. Nothing went out: the send threw. Checking the
      // result beforehand would clone it twice (#82, finding 15).
      if ('result' in message && cause?.type === 'handlerSettled') {
        // Built-in transports wrap the platform's `DataCloneError`.
        const { name, message: text } = describe(
          error instanceof IwpcTransportError && error.cause !== undefined
            ? error.cause
            : error
        );
        try {
          open.transport.send(
            failure(message.id, ErrorCode.HandlerError, text, { name })
          );
        } catch {
          // Closed meanwhile: lost, as any message on a closed transport.
        }
      }
      // `$/cancel`, `$/bye` and `$/ping` carry plain data.
    }
  }

  // Obligation 3: one timer per `timerKey`. `armTimer` replaces, `clearTimer`
  // cancels, and a timer that fires removes itself from the table before
  // its event is fed. The identity check makes a cleared or replaced timer
  // a no-op even if its callback was already queued by the host.
  #armTimer(timer: TimerId, ms: number): void {
    const key = timerKey(timer);
    this.#clearTimer(timer);
    const delay = Math.min(Math.max(ms, 0), MAX_DELAY);
    const due = Date.now() + delay;
    const handle = setTimeout(() => {
      if (this.#timers.get(key) !== handle) return;
      this.#timers.delete(key);
      if (timer.kind === 'heartbeatTimeout') {
        const wait = this.#heartbeatGrace(due);
        if (wait > 0) {
          this.#armTimer(timer, wait);
          return;
        }
      }
      this.#feed({ type: 'timer', timer });
    }, delay);
    this.#timers.set(key, handle);
  }

  /**
   * Obligation 3 (#36): how much longer the heartbeat timeout that fired
   * now (it was due at `due`) waits before it counts. Waiting is a timer
   * that fires late, which the model allows; a peer that never answers is
   * still declared lost, at most one grace period later.
   *
   * - It counts only once a `$/ping` has gone unanswered for
   *   `timeout - interval` ms. In a page whose timers run normally that is
   *   always so when it fires (the ping went out at most `interval` after the
   *   last answer). In a page whose timers are throttled (a hidden tab wakes
   *   up once a minute) the tick and the timeout run back to back, and the
   *   ping just sent has had no time to be answered.
   * - A timeout that fires late (by `interval` or more: this page was
   *   frozen, throttled or busy) waits once more, so that an answer already
   *   queued behind it is read first.
   *
   * Each wait happens at most once per period (a valid answer starts a new
   * one), so the timeout always counts in the end. An invalid answer to a
   * `$/ping` leaves it out (`step`), so it does not reset the wait (#82,
   * finding 3).
   */
  #heartbeatGrace(due: number): number {
    const state = this.#state;
    const heartbeat = state.heartbeat;
    if (heartbeat === null || state.conn.status !== 'connected') return 0;
    const now = Date.now();
    const need = heartbeat.timeout - heartbeat.interval;
    const ping = state.conn.session.ping;
    const sent = this.#pingSent;
    // No ping out: the tick has not run since the last answer. Once.
    if (ping === null || sent === undefined || sent.id !== ping) {
      if (this.#heartbeatIdleWaited) return 0;
      this.#heartbeatIdleWaited = true;
      return need;
    }
    const left = sent.at + need - now;
    if (left > 0) return left;
    if (!this.#heartbeatWaited && now - due >= heartbeat.interval) {
      this.#heartbeatWaited = true;
      return need;
    }
    return 0;
  }

  #clearTimer(timer: TimerId): void {
    const key = timerKey(timer);
    const handle = this.#timers.get(key);
    if (handle === undefined) return;
    clearTimeout(handle);
    this.#timers.delete(key);
  }

  // -------------------------------------------------------------------------
  // Calls (caller side)

  #call(
    remote: ContractDefinition,
    fallback: number,
    method: string,
    params: JsonRpcParams | undefined,
    options: CallOptions | undefined
  ): Promise<unknown> {
    const timeout = options?.timeout ?? fallback;
    const signal = options?.signal;
    try {
      checkDuration(timeout, 'timeout');
      checkParams(method, params);
    } catch (error) {
      return Promise.reject(error);
    }
    if (signal?.aborted === true) {
      return Promise.reject(new IwpcAbortError(method, signal.reason));
    }
    // Obligation 4: a fresh ref per call.
    const ref = this.#nextCall++;
    return new Promise<unknown>((resolve, reject) => {
      const entry: PendingCallEntry = {
        method,
        remote,
        timeout,
        started: Date.now(),
        signal,
        resolve,
        reject,
        cleanup: () => {}
      };
      this.#calls.set(ref, entry);
      if (signal !== undefined) {
        const onAbort = (): void => this.#feed({ type: 'abort', ref });
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.#feed({
        type: 'call',
        ref,
        method,
        params,
        timeout: Math.min(Math.max(timeout, 0), MAX_DELAY)
      });
    });
  }

  // Obligation 4: a call's promise settles only here, from `settle`, which
  // `step` emits once per call (SettleOnce); the entry is removed first so
  // a second `settle` for the ref would be a no-op.
  #settle(ref: CallRef, outcome: CallOutcome): void {
    const entry = this.#calls.get(ref);
    if (entry === undefined) return;
    this.#calls.delete(ref);
    entry.cleanup();
    if (outcome.ok) {
      this.#resolveValidated(entry, outcome.result);
      return;
    }
    entry.reject(this.#callError(entry, outcome));
  }

  /** The caller validates the result (the receiver validates). */
  #resolveValidated(entry: PendingCallEntry, raw: unknown): void {
    const schema = lookup(entry.remote, entry.method)?.result;
    if (schema === undefined) {
      entry.resolve(raw);
      return;
    }
    // Validation runs after the call's timer was cleared: it still ends by
    // the call's deadline and when the peer closes, whatever the schema
    // does (#50).
    let done = false;
    const finish = (settle: () => void): void => {
      if (done) return;
      done = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      this.#validating.delete(fail);
      settle();
    };
    const fail = (error: unknown): void => finish(() => entry.reject(error));
    // The caller's signal still counts until the result is checked (#82,
    // finding 13): `step` has settled the call, so this listener is the
    // shell's own.
    const signal = entry.signal;
    const onAbort = (): void =>
      fail(new IwpcAbortError(entry.method, signal?.reason));
    signal?.addEventListener('abort', onAbort, { once: true });
    const remaining = entry.started + entry.timeout - Date.now();
    const deadline = setTimeout(
      () => fail(new IwpcTimeoutError(entry.method, entry.timeout)),
      Math.min(Math.max(remaining, 0), MAX_DELAY)
    );
    this.#validating.add(fail);
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    void validate(schema, raw).then(async (first) => {
      // A handler that returned nothing answers `null` (#40); a result
      // schema that refuses `null` but takes `undefined` (`void`) gets that.
      let result = first;
      if (!first.ok && raw === null) {
        const none = await validate(schema, undefined);
        if (none.ok) result = none;
      }
      finish(() => {
        if (result.ok) entry.resolve(result.value);
        else
          entry.reject(new IwpcInvalidResultError(entry.method, result.issues));
      });
    });
  }

  #callError(
    entry: PendingCallEntry,
    outcome: Extract<CallOutcome, { ok: false }>
  ): IwpcError {
    switch (outcome.kind) {
      case 'timeout':
        return new IwpcTimeoutError(entry.method, entry.timeout);
      case 'aborted':
        return new IwpcAbortError(entry.method, entry.signal?.reason);
      case 'disposed':
        return new IwpcDisposedError();
      case 'connectionLost':
        return new IwpcConnectionLostError();
      case 'transport':
        return new IwpcTransportError(
          `Call '${entry.method}' could not be sent`,
          { cause: entry.sendError }
        );
      case 'methodNotFound':
      case 'invalidParams':
      case 'remote':
        return errorFromResponse(entry.method, outcome.kind, outcome.error);
      case 'protocol':
        return outcome.error === undefined
          ? new IwpcProtocolError(
              'reservedMethod',
              `'${entry.method}' is reserved and cannot be called`
            )
          : errorFromResponse(entry.method, 'protocol', outcome.error);
    }
  }

  // -------------------------------------------------------------------------
  // Handlers (callee side)

  #startHandler(
    ref: HandlerRef,
    method: string,
    params: JsonRpcParams | undefined
  ): void {
    const entry: HandlerEntry = {
      method,
      controller: new AbortController(),
      reported: false
    };
    const limit =
      this.#config.maxConcurrentHandlers ?? DEFAULT_MAX_CONCURRENT_HANDLERS;
    const busy = this.#handlers.size >= limit;
    this.#handlers.set(ref, entry);
    if (busy) {
      // Settled at once, its handler never run: a `HandlerSettles` step
      // like any other, answered with an error (#82, finding 14).
      this.#reportHandler(ref, {
        ok: false,
        kind: 'threw',
        name: 'TooManyRequests',
        message: `More than ${limit} requests are running; '${method}' was not run`
      });
      return;
    }
    // The whole unit (lookup, validation, user code) runs from here. An
    // async function turns a synchronous throw into a rejection, so every
    // path ends in `report` (obligation 4).
    runHandler(this.#config.serve, method, params, {
      signal: entry.controller.signal,
      peer: this.peer
    }).then(
      (outcome) => this.#reportHandler(ref, outcome),
      (error: unknown) => this.#reportHandler(ref, threw(error))
    );
  }

  /**
   * Obligation 4: exactly one `handlerSettled` per `startHandler`. An abort
   * (`$/cancel` or session end) reports at once, so the caller gets its
   * `-32001` even if the handler ignores its signal; whatever the handler
   * does later is not reported again.
   */
  #reportHandler(ref: HandlerRef, outcome: HandlerOutcome): void {
    const entry = this.#handlers.get(ref);
    if (entry === undefined || entry.reported) return;
    entry.reported = true;
    this.#handlers.delete(ref);
    this.#feed({ type: 'handlerSettled', handler: ref, outcome });
  }

  #abortHandler(ref: HandlerRef): void {
    const entry = this.#handlers.get(ref);
    if (entry === undefined) return;
    // `abort()` runs the handler's abort listeners synchronously; anything
    // they feed waits in the queue (obligation 1).
    entry.controller.abort(new IwpcAbortError(entry.method));
    this.#reportHandler(ref, {
      ok: false,
      kind: 'threw',
      name: 'AbortError',
      message: 'Aborted'
    });
  }

  #deliverNotification(
    method: string,
    params: JsonRpcParams | undefined
  ): void {
    const id = currentTransport(this.#state);
    const signal =
      id === null
        ? AbortSignal.abort()
        : (this.#transports.get(id)?.session.signal ?? AbortSignal.abort());
    const serve = this.#config.serve;
    const definition = lookup(serve?.contract, method);
    const handler = lookup(
      serve?.handlers as Record<string, unknown> | undefined,
      method
    );
    if (
      definition === undefined ||
      definition.result !== undefined ||
      typeof handler !== 'function'
    ) {
      this.#reportProtocolError(
        new IwpcProtocolError(
          'unknownNotification',
          `Notification '${method}' is not served by this window`,
          { method, params }
        )
      );
      return;
    }
    void validateParams(definition.params, params).then((result) => {
      if (!result.ok) {
        this.#reportProtocolError(
          new IwpcProtocolError(
            'invalidNotificationParams',
            `Invalid params for notification '${method}'`,
            { method, issues: result.issues }
          )
        );
        return;
      }
      // As an event listener's: a throw is reported as an uncaught error
      // and does not stop the peer; what the handler returns is ignored,
      // so a promise it returns that rejects is the page's unhandled
      // rejection, not turned into a thrown error (#82, finding 16).
      try {
        void (handler as NotificationHandler)(result.value, {
          signal,
          peer: this.peer
        });
      } catch (error) {
        rethrow(error);
      }
    });
  }

  // -------------------------------------------------------------------------
  // State

  #stateChanged(status: PeerStatus, reason: CloseReason | undefined): void {
    this.#status = status;
    const closeReason = status === 'closed' ? reason : undefined;
    if (status === 'connected' && !this.#readySettled) {
      this.#readySettled = true;
      this.#resolveReady(this.peer);
    }
    if (status === 'closed') {
      if (!this.#readySettled) {
        this.#readySettled = true;
        this.#rejectReady(
          closeReason === 'disposed'
            ? new IwpcDisposedError('The peer was closed before it connected')
            : new IwpcHandshakeError(handshakeFailure(closeReason))
        );
      }
      try {
        this.#config.handshake.close();
      } catch (error) {
        rethrow(error);
      }
      this.#offers.clear();
      // A call still validating its result rejects as a pending call does:
      // disposed only if this side closed it (#82, finding 13).
      for (const fail of [...this.#validating]) {
        fail(
          closeReason === 'disposed'
            ? new IwpcDisposedError('The peer closed while validating a result')
            : new IwpcConnectionLostError()
        );
      }
    }
    for (const listener of [...this.#listeners]) {
      try {
        listener(status, closeReason);
      } catch (error) {
        rethrow(error);
      }
    }
  }

  #reportProtocolError(error: IwpcProtocolError): void {
    const report = this.#config.onProtocolError;
    if (report === undefined) return;
    try {
      report(error);
    } catch (thrown) {
      rethrow(thrown);
    }
  }

  /**
   * After each step: tell the tree when the current session changed (a
   * session ending and the next starting in one step are two calls).
   */
  #noticeSession(): void {
    const now = currentTransport(this.#state);
    if (now === this.#treeSession) return;
    const listener = this.#tree;
    const had = this.#treeSession !== null;
    this.#treeSession = now;
    if (listener === undefined) return;
    try {
      if (had) listener.session(false);
      if (now !== null) listener.session(true);
    } catch (error) {
      rethrow(error);
    }
  }

  treeSend(params: JsonRpcParams): void {
    this.#feed({ type: 'treeSend', params });
  }

  treeNoticeEnd(): (() => void) | undefined {
    const transport = currentTransport(this.#state);
    if (transport === null) return undefined;
    return () => {
      if (this.#status === 'closed') return;
      this.#feed({ type: 'endNoticed', transport });
    };
  }

  treeListen(listener: TreeLinkListener | undefined): void {
    this.#tree = listener;
    if (listener !== undefined && this.#treeSession !== null) {
      listener.session(true);
    }
  }

  // -------------------------------------------------------------------------
  // Lifecycle

  dispose(): void {
    this.#feed({ type: 'dispose' });
  }

  /** Obligation 7: the back/forward cache, as `step` events (R13). */
  feedLifecycle(type: 'suspend' | 'resume'): void {
    // The peer's `$/bye`s go out before the handshake path lets go; the
    // path listens again before the peer posts its next `$/connect`.
    if (type === 'resume' && this.#status !== 'closed')
      this.#config.handshake.resume?.();
    this.#feed({ type });
    // A call still validating its result is pending: a frozen page keeps
    // no timer for it, and it rejects as the session's other calls did
    // (`SuspendIsQuiet`; #82, finding 13).
    if (type === 'suspend') {
      for (const fail of [...this.#validating])
        fail(new IwpcConnectionLostError());
    }
    if (type === 'suspend' && this.#status !== 'closed')
      this.#config.handshake.suspend?.();
  }

  gone(reason: GoneReason): void {
    if (this.#status === 'closed' || this.#goneDispose !== undefined) return;
    // The other end is gone: its session transport counts as closed (the
    // model's `TransportClosed`), then the peer closes for good. The close
    // reports `reason` only if this `dispose` is what closes the peer.
    const id = currentTransport(this.#state);
    if (id !== null) this.#feed({ type: 'transportClosed', transport: id });
    const dispose: PeerEvent = { type: 'dispose' };
    this.#goneDispose = { event: dispose, reason };
    this.#feed(dispose);
  }

  // -------------------------------------------------------------------------
  // The user-facing object

  setTreeApi(api: PeerTreeApi): void {
    this.#treeApi ??= api;
  }

  facade<C extends ContractDefinition>(
    remote: C,
    timeout: number | undefined
  ): Peer<C> {
    return this.#makePeer(remote, timeout ?? this.#config.timeout);
  }

  #makePeer<C extends ContractDefinition>(
    remote: C,
    fallback: number
  ): Peer<C> {
    const call: Record<string, unknown> = {};
    const notify: Record<string, unknown> = {};
    for (const method of Object.keys(remote)) {
      const definition = remote[method];
      if (definition === undefined) continue;
      const hasParams = definition.params !== undefined;
      if (definition.result !== undefined) {
        call[method] = hasParams
          ? (params: JsonRpcParams, options?: CallOptions) =>
              this.#call(remote, fallback, method, params, options)
          : (options?: CallOptions) =>
              this.#call(remote, fallback, method, undefined, options);
      } else {
        notify[method] = hasParams
          ? (params: JsonRpcParams) => {
              checkParams(method, params);
              this.#feed({ type: 'notify', method, params });
            }
          : () => this.#feed({ type: 'notify', method });
      }
    }
    const readStatus = (): PeerStatus => this.#status;
    const treeApi = (): PeerTreeApi | undefined => this.#treeApi;
    const peer = {
      call: Object.freeze(call),
      notify: Object.freeze(notify),
      get state(): PeerStatus {
        return readStatus();
      },
      onStateChange: (listener: StateListener): (() => void) => {
        // Wrapped so that adding the same function twice is two subscriptions.
        const entry: StateListener = (state, reason) => listener(state, reason);
        this.#listeners.add(entry);
        return () => {
          this.#listeners.delete(entry);
        };
      },
      close: (): void => {
        const api = treeApi();
        if (api === undefined) this.dispose();
        else api.release(() => this.dispose());
      },
      get windowId(): WindowId | undefined {
        return treeApi()?.windowId();
      },
      get lifetime(): Lifetime | undefined {
        return treeApi()?.lifetime();
      },
      closeWindow: (options?: CloseWindowOptions): Promise<CloseResult> => {
        const api = treeApi();
        return api === undefined
          ? Promise.reject(
              new TypeError(
                'closeWindow(): only peers from open() or attach() can close their window'
              )
            )
          : api.closeWindow(options);
      }
    };
    // `call` and `notify` are built from the contract's keys at run time;
    // their types come from `CallApi` / `NotifyApi` of the same contract.
    return Object.freeze(peer) as unknown as Peer<C>;
  }
}

// ---------------------------------------------------------------------------
// Helpers

type NotificationHandler = (params: unknown, ctx: HandlerContext) => unknown;
type RequestHandler = (params: unknown, ctx: HandlerContext) => unknown;

/** Obligation 8: `Inbound.request` comes from the parse failure. */
function toInbound(data: unknown): Inbound {
  const parsed = parseMessage(data);
  return parsed.ok
    ? { ok: true, message: parsed.message }
    : { ok: false, error: parsed.error, request: parsed.error.request };
}

/** Own properties only (`Object.hasOwn`), never `in`. */
function lookup<T>(
  table: Readonly<Record<string, T>> | undefined,
  key: string
): T | undefined {
  if (table === undefined || !Object.hasOwn(table, key)) return undefined;
  return table[key];
}

type ParamsResult =
  | { ok: true; value: unknown }
  | { ok: false; issues: ValidationIssue[] };

async function validateParams(
  schema: Parameters<typeof validate>[0] | undefined,
  params: JsonRpcParams | undefined
): Promise<ParamsResult> {
  if (schema !== undefined) return validate(schema, params);
  // A procedure without `params` takes none; its handler gets `undefined`.
  return params === undefined
    ? { ok: true, value: undefined }
    : { ok: false, issues: [{ message: 'This procedure takes no params' }] };
}

/** Lookup, params validation, user code, result check: one handler unit. */
async function runHandler(
  serve: Implementation<ContractDefinition> | undefined,
  method: string,
  params: JsonRpcParams | undefined,
  ctx: HandlerContext
): Promise<HandlerOutcome> {
  const definition = lookup(serve?.contract, method);
  const handler = lookup(
    serve?.handlers as Record<string, unknown> | undefined,
    method
  );
  // Only request procedures can be called; a notification procedure called
  // as a request is not found either.
  if (
    definition === undefined ||
    definition.result === undefined ||
    typeof handler !== 'function'
  ) {
    return { ok: false, kind: 'methodNotFound' };
  }
  const validated = await validateParams(definition.params, params);
  if (!validated.ok) {
    return { ok: false, kind: 'invalidParams', issues: validated.issues };
  }
  ctx.signal.throwIfAborted();
  const result: unknown = await (handler as RequestHandler)(
    validated.value,
    ctx
  );
  // Obligation 6: a result that cannot be sent is answered as a failure
  // when its response is sent (`#send`).
  return { ok: true, result };
}

/** An error's name and message, as a `threw` outcome reports them. */
function describe(error: unknown): { name: string; message: string } {
  let name = 'Error';
  let message = 'Handler failed';
  try {
    if (error instanceof Error) {
      name = error.name;
      message = error.message;
    } else {
      message = String(error);
    }
  } catch {
    // A hostile error object: keep the defaults.
  }
  return { name, message };
}

function threw(error: unknown): HandlerOutcome {
  return { ok: false, kind: 'threw', ...describe(error) };
}

/** User code (listeners, notification handlers) must not break the shell. */
function rethrow(error: unknown): void {
  queueMicrotask(() => {
    throw error;
  });
}

function protocolMessage(reason: ProtocolErrorReason): string {
  switch (reason) {
    case 'invalidMessage':
      return 'Received an invalid JSON-RPC message';
    case 'nullIdFailure':
      return 'Received an error response without id';
    case 'unexpectedMethod':
      return 'Received a reserved method where it is not allowed';
    case 'duplicateRequestId':
      return "Received a request with a running request's id";
    case 'invalidCancel':
      return 'Received $/cancel without a valid id';
    case 'invalidPong':
      return 'Received an invalid $/ping answer';
    case 'invalidConnect':
      return 'Received $/connect with invalid params';
    case 'invalidConnectResult':
      return 'Received an invalid $/connect result';
    case 'unexpectedMessage':
      return 'Received a message that has no meaning on this path';
    case 'invalidTree':
      return 'Received a $/tree message that is malformed or not expected here';
  }
}

/** Why a `singleSession` peer's one session ended, as a close reason. */
function endOfSingleSession(cause: PeerEvent | undefined): CloseReason {
  return cause?.type === 'received' ? 'bye' : 'transportClosed';
}

function handshakeFailure(reason: CloseReason | undefined): string {
  switch (reason) {
    case 'windowClosed':
      return 'The other window was closed before it connected';
    case 'transportClosed':
      return 'The transport closed before the peer connected';
    case 'bye':
      return 'The other window said goodbye before it connected';
    case 'attemptsExhausted':
      return 'No $/connect attempt left';
    default:
      return 'The other window did not connect in time';
  }
}
