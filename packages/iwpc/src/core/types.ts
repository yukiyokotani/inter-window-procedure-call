import type {
  JsonRpcErrorObject,
  JsonRpcId,
  JsonRpcMessage,
  JsonRpcParams,
  ParseFailure,
  ParsedMessage
} from '../wire';

/**
 * Vocabulary of the pure peer state machine. Every name here maps to the
 * TLA+ model in `packages/iwpc/spec/Iwpc.tla`; the README there has the
 * action ↔ event table. `step` never performs I/O: the shell (`peer.ts`)
 * turns the world into {@link PeerEvent}s and executes {@link PeerEffect}s,
 * in order, before it feeds the next event.
 */

export type Role = 'parent' | 'child';

/** Observable connection state (`peer.state`). `closed` is terminal. */
export type PeerStatus = 'connecting' | 'connected' | 'reconnecting' | 'closed';

/**
 * Opaque, shell-assigned identity of one session transport (a model _link_).
 * The parent's `step` allocates them (`openTransport`); the child's shell
 * assigns one to every transport offered with a `$/connect` result.
 */
export type TransportId = number;

/** Shell-assigned identity of one outbound call; settles it (`settle`). */
export type CallRef = number;

/** `step`-assigned identity of one inbound request being handled. */
export type HandlerRef = number;

// ---------------------------------------------------------------------------
// Options

export type HeartbeatOptions = {
  /** Milliseconds between `$/ping` requests. */
  readonly interval: number;
  /**
   * Milliseconds without a valid `$/ping` answer (`null` result) after which
   * the session counts as lost. Measured from the session start and from
   * every valid answer, so it must exceed `interval`.
   */
  readonly timeout: number;
};

type CommonOptions = {
  /** This page load's epoch nonce (prefix of every id it generates). */
  readonly epoch: string;
  /** Milliseconds to wait for the handshake (R4 for the parent). */
  readonly handshakeTimeout: number;
  readonly heartbeat?: HeartbeatOptions | undefined;
};

export type ParentOptions = CommonOptions & {
  readonly role: 'parent';
  /**
   * Serve only the child page (epoch) accepted first; a final `$/bye` from
   * it closes the peer (R14). For sandboxed iframes, whose opaque origin
   * cannot tell one document from the next.
   */
  readonly pin?: boolean | undefined;
};

export type ChildOptions = CommonOptions & {
  readonly role: 'child';
  /**
   * Milliseconds before the first repost of a `$/connect` attempt (R3);
   * each later repost of the same attempt waits twice as long as the one
   * before, up to `MAX_CONNECT_RETRY_INTERVAL` (#82, finding 9).
   */
  readonly connectRetryInterval: number;
  /**
   * `$/connect` attempts one page may start (the first included); when a
   * session is lost with none left, the child closes. Default: unlimited.
   * (The model's `MaxAttempts` bound, made an option.)
   */
  readonly maxAttempts?: number | undefined;
};

export type PeerOptions = ParentOptions | ChildOptions;

// ---------------------------------------------------------------------------
// State

/** An outbound call waiting for its response (model: a `pending` call). */
export type PendingCall = {
  readonly ref: CallRef;
  /** Wire id `"<epoch>:<n>"`. */
  readonly id: string;
};

/** An inbound request whose handler runs (model: a `handlers` element). */
export type RunningHandler = {
  readonly ref: HandlerRef;
  readonly id: JsonRpcId;
  /** Its signal was aborted (`$/cancel`); never aborted twice (R11). */
  readonly aborted: boolean;
};

/**
 * One session: one transport, the calls and handlers that belong to it.
 * Pending calls and running handlers exist only inside a session, so a
 * session end cannot leave one behind (SessionIsolation by construction).
 */
export type Session = {
  readonly transport: TransportId;
  readonly pending: readonly PendingCall[];
  readonly handlers: readonly RunningHandler[];
  /** Id of the `$/ping` awaiting its answer, if any. */
  readonly ping: string | null;
  /**
   * Ids of the requests started in this session, oldest first, at most
   * `REQUEST_MEMORY` (`step.ts`) (model: `seen`, R12). A request whose id is here
   * is dropped: it already ran.
   */
  readonly seen: readonly JsonRpcId[];
};

/**
 * Parent only: `offered` is the session transport it offered with a
 * `$/connect` result and on which it waits for the child's `$/ready` (model:
 * `link["parent"]` while not connected, R20).
 */
export type Connecting = {
  readonly status: 'connecting';
  readonly offered?: TransportId;
};
export type Connected = {
  readonly status: 'connected';
  readonly session: Session;
};
export type Reconnecting = {
  readonly status: 'reconnecting';
  readonly offered?: TransportId;
};
export type Closed = { readonly status: 'closed' };

export type Connection = Connecting | Connected | Reconnecting | Closed;

type CommonState = {
  readonly epoch: string;
  readonly handshakeTimeout: number;
  readonly heartbeat: HeartbeatOptions | null;
  /** Next `<n>` of `"<epoch>:<n>"` for calls and pings (model: `issued`). */
  readonly nextSeq: number;
  /** Next handler ref. */
  readonly nextHandler: HandlerRef;
  readonly conn: Connection;
};

export type ParentState = CommonState & {
  readonly role: 'parent';
  /** Id of the `$/connect` last accepted (model: `accepted`); R3. */
  readonly accepted: JsonRpcId | null;
  /** Id of the next session transport (model: `nextLink`). */
  readonly nextTransport: TransportId;
  /** `pin` option (model: `PinChild`). */
  readonly pin: boolean;
  /** Epoch of the child page served when pinned (model: `pinned`). */
  readonly pinned: string | null;
};

export type ChildState = CommonState & {
  readonly role: 'child';
  readonly connectRetryInterval: number;
  readonly maxAttempts: number;
  /** Current `$/connect` attempt, from 1 (model: `attempt`). */
  readonly attempt: number;
  /**
   * Posts of the current attempt's `$/connect` so far (model: `sends`).
   * Spaces the reposts out.
   */
  readonly sends: number;
  /**
   * The page is in the back/forward cache: (re)connecting, but no attempt
   * runs until `resume` (model: `frozen["child"]`, R13).
   */
  readonly suspended: boolean;
};

export type PeerState = ParentState | ChildState;

// ---------------------------------------------------------------------------
// Events

/** Result of a handler as the shell reports it (`handlerSettled`). */
export type HandlerOutcome =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly kind: 'methodNotFound' }
  | {
      readonly ok: false;
      readonly kind: 'invalidParams';
      /** Plain `{ message, path? }` issues. */
      readonly issues: readonly unknown[];
    }
  | {
      readonly ok: false;
      readonly kind: 'threw';
      readonly name: string;
      readonly message: string;
    };

/** An inbound message as the shell hands it over: already parsed. */
export type Inbound =
  | { readonly ok: true; readonly message: ParsedMessage }
  | {
      readonly ok: false;
      readonly error: ParseFailure;
      /**
       * The raw message had a `method` (an invalid _request_): only these are
       * answered, with `-32600`. Set by the shell.
       */
      readonly request: boolean;
    };

export type TimerId =
  /** The call's timeout (model `CallTimeout`). */
  | { readonly kind: 'call'; readonly ref: CallRef }
  /** Handshake timeout: child while (re)connecting, parent while connecting. */
  | { readonly kind: 'handshake' }
  /** Child: post the current `$/connect` attempt (again). */
  | { readonly kind: 'connectRetry' }
  /** Send the next `$/ping`. */
  | { readonly kind: 'heartbeat' }
  /** No valid `$/ping` answer in time. */
  | { readonly kind: 'heartbeatTimeout' };

export type PeerEvent =
  /** The user calls a procedure. `ref` is fresh; `timeout` in ms. */
  | {
      readonly type: 'call';
      readonly ref: CallRef;
      readonly method: string;
      readonly params?: JsonRpcParams | undefined;
      readonly timeout: number;
    }
  /** The user sends a notification. Dropped while not connected. */
  | {
      readonly type: 'notify';
      readonly method: string;
      readonly params?: JsonRpcParams | undefined;
    }
  /**
   * Send a window-tree message as a `$/tree` notification on the current
   * session (dropped when not connected; the tree treats the edge as down).
   */
  | { readonly type: 'treeSend'; readonly params: JsonRpcParams }
  /** The call's `AbortSignal` fired. */
  | { readonly type: 'abort'; readonly ref: CallRef }
  /**
   * Sending the call's request threw (`IwpcTransportError`, e.g. a payload
   * that cannot be cloned). Rejects the call; nothing is sent.
   */
  | { readonly type: 'sendFailed'; readonly ref: CallRef }
  /** `dispose()` or `pagehide` (not `persisted`). */
  | { readonly type: 'dispose' }
  /** `pagehide` with `persisted`: the page goes into the back/forward cache (R13). */
  | { readonly type: 'suspend' }
  /** `pageshow` with `persisted`: the page came back from the back/forward cache (R13). */
  | { readonly type: 'resume' }
  /** A message arrived on a session transport. */
  | {
      readonly type: 'received';
      readonly transport: TransportId;
      readonly inbound: Inbound;
    }
  /**
   * A message arrived on the handshake path. A `$/connect` result carries
   * the session transport the shell made from it (`offered`); if `step`
   * does not `openTransport` it in the same step, the shell drops it
   * without closing it.
   */
  | {
      readonly type: 'handshakeReceived';
      readonly inbound: Inbound;
      readonly offered?: TransportId | undefined;
    }
  /** A handler started by `startHandler` finished (exactly once per ref). */
  | {
      readonly type: 'handlerSettled';
      readonly handler: HandlerRef;
      readonly outcome: HandlerOutcome;
    }
  /** An armed timer fired (the shell removed it from its armed set). */
  | { readonly type: 'timer'; readonly timer: TimerId }
  /** A transport reported that it closed. */
  | { readonly type: 'transportClosed'; readonly transport: TransportId }
  /**
   * The shell noticed that the other side's page ended (its Web Lock was
   * released) while `transport` was the session. The model's
   * `HeartbeatTimeout`: it may also fire while the other page is merely
   * reloading, and does nothing once that session is over.
   */
  | { readonly type: 'endNoticed'; readonly transport: TransportId };

// ---------------------------------------------------------------------------
// Effects

/** Why a call was rejected; the shell maps each to an error class. */
export type CallErrorKind =
  /** `IwpcTimeoutError` */
  | 'timeout'
  /** `IwpcAbortError` */
  | 'aborted'
  /** `IwpcDisposedError` */
  | 'disposed'
  /** `IwpcConnectionLostError` */
  | 'connectionLost'
  /** `IwpcMethodNotFoundError` (-32601) */
  | 'methodNotFound'
  /** `IwpcInvalidParamsError` (-32602, `error.data.issues`) */
  | 'invalidParams'
  /** `IwpcRemoteError` (-32603, -32000, -32001 and any other code) */
  | 'remote'
  /** `IwpcProtocolError` (-32700, -32600) */
  | 'protocol'
  /** `IwpcTransportError` (`sendFailed`) */
  | 'transport';

export type CallOutcome =
  /** Raw result: the shell validates it against the result schema. */
  | { readonly ok: true; readonly result: unknown }
  | {
      readonly ok: false;
      readonly kind: CallErrorKind;
      /** The remote error object, for kinds that come from a response. */
      readonly error?: JsonRpcErrorObject | undefined;
    };

export type ClosedReason =
  | 'disposed'
  /**
   * A final `$/bye` from the other side: from the parent (child, R9), or
   * from the pinned child page (pinned parent, R14).
   */
  | 'bye'
  /**
   * The first handshake timed out (R4). A reconnecting child starts a new
   * attempt instead (R19) and closes only with `attemptsExhausted`. A
   * parent has a handshake timer only before its first session, also while
   * the child it offered a transport to has not confirmed it (R20).
   */
  | 'handshakeTimeout'
  /** Child: session lost with no `$/connect` attempt left. */
  | 'attemptsExhausted';

export type ProtocolErrorReason =
  /** Unparseable or invalid JSON-RPC message (`detail`: the parse failure). */
  | 'invalidMessage'
  /** A failure response with `id: null`. */
  | 'nullIdFailure'
  /** A method that is not allowed on this path or in this form. */
  | 'unexpectedMethod'
  /** A request whose id was already started in this session (running or answered): dropped (R12). */
  | 'duplicateRequestId'
  /** `$/cancel` without a valid `{ id }`. */
  | 'invalidCancel'
  /** A `$/ping` answer that is not exactly `null` (or an error). */
  | 'invalidPong'
  /** `$/connect` without valid `{ protocol: 1, epoch }` params. */
  | 'invalidConnect'
  /** A `$/connect` result that is not `{ protocol: 1, epoch }`, or without a transport. */
  | 'invalidConnectResult'
  /** A message that has no meaning on this path (e.g. a request on the handshake path). */
  | 'unexpectedMessage'
  /**
   * A `$/tree` message the window tree cannot read, or one to a peer that
   * is not part of the tree (`connect()`); reported by the shell (#82,
   * finding 21).
   */
  | 'invalidTree';

export type PeerEffect =
  /** Send on a session transport. */
  | {
      readonly type: 'send';
      readonly transport: TransportId;
      readonly message: JsonRpcMessage;
    }
  /**
   * Post on the handshake path. Child: a `$/connect` request. Parent: the
   * `$/connect` result, carrying session transport `transport` (opened by
   * the `openTransport` just before it).
   */
  | {
      readonly type: 'sendHandshake';
      readonly message: JsonRpcMessage;
      readonly transport?: TransportId | undefined;
    }
  /**
   * Parent: create session transport `transport` for `$/connect` id
   * `connectId` (R1). Child: start using the transport offered with the
   * event being processed.
   */
  | {
      readonly type: 'openTransport';
      readonly transport: TransportId;
      readonly connectId: JsonRpcId;
    }
  /** Close a session transport (idempotent). */
  | { readonly type: 'closeTransport'; readonly transport: TransportId }
  /** Arm (or re-arm, replacing) a timer. */
  | { readonly type: 'armTimer'; readonly timer: TimerId; readonly ms: number }
  /** Cancel a timer (no-op when not armed). */
  | { readonly type: 'clearTimer'; readonly timer: TimerId }
  /** Settle the call `ref` (exactly once per call). */
  | {
      readonly type: 'settle';
      readonly ref: CallRef;
      readonly outcome: CallOutcome;
    }
  /**
   * Run the handler for an inbound request: look up `method`, validate
   * `params`, call it with a fresh `AbortSignal`, then report
   * `handlerSettled` with this `handler` ref, also after an abort.
   */
  | {
      readonly type: 'startHandler';
      readonly handler: HandlerRef;
      readonly method: string;
      readonly params: JsonRpcParams | undefined;
    }
  /** Abort the handler's signal (at most once per handler, R11). */
  | { readonly type: 'abortHandler'; readonly handler: HandlerRef }
  /** Validate and dispatch an inbound user notification. */
  | {
      readonly type: 'deliverNotification';
      readonly method: string;
      readonly params: JsonRpcParams | undefined;
    }
  /**
   * A `$/tree` notification on the current session, in order with the
   * session's other messages: hand it to the window tree.
   */
  | { readonly type: 'deliverTree'; readonly params: JsonRpcParams | undefined }
  /** For `onProtocolError`. Never changes state. */
  | {
      readonly type: 'protocolError';
      readonly reason: ProtocolErrorReason;
      readonly detail?: unknown;
    }
  /** The observable status changed. */
  | {
      readonly type: 'stateChanged';
      readonly status: PeerStatus;
      /** Set when `status` is `closed`. */
      readonly reason?: ClosedReason | undefined;
    };

export type StepResult = readonly [PeerState, readonly PeerEffect[]];
