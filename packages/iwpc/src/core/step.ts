import {
  ErrorCode,
  ReservedMethod,
  failure,
  isReservedMethod,
  notification,
  request,
  success
} from '../wire';
import type {
  JsonRpcId,
  JsonRpcMessage,
  JsonRpcParams,
  ParsedMessage
} from '../wire';
import { exhaustive } from './selectors';
import type {
  CallErrorKind,
  CallRef,
  ChildState,
  Connected,
  Connection,
  HandlerOutcome,
  HandlerRef,
  Inbound,
  ParentState,
  PeerEffect,
  PeerEvent,
  PeerOptions,
  PeerState,
  PeerStatus,
  Session,
  StepResult,
  TimerId,
  TransportId
} from './types';

/**
 * The pure peer state machine. Each `step` branch is one action of
 * `packages/iwpc/spec/Iwpc.tla`; the action's name is given at the branch.
 * `step` is total: it never throws, and an event that has no meaning in the
 * current state is a no-op (`[state, []]`).
 */

/** `$/connect` protocol version. */
export const PROTOCOL_VERSION = 1;

/**
 * How many request ids a session remembers (R12). A request repeated after
 * this many later requests were started runs again; the model's bounds never
 * reach it.
 */
export const REQUEST_MEMORY = 1024;

const NO_EFFECTS: readonly PeerEffect[] = [];

const HANDSHAKE: TimerId = { kind: 'handshake' };
const CONNECT_RETRY: TimerId = { kind: 'connectRetry' };
const HEARTBEAT: TimerId = { kind: 'heartbeat' };
const HEARTBEAT_TIMEOUT: TimerId = { kind: 'heartbeatTimeout' };

/** The model's `Init` for one role, plus the timers it starts. */
export function initialState(options: PeerOptions): StepResult {
  const common = {
    epoch: options.epoch,
    handshakeTimeout: options.handshakeTimeout,
    heartbeat: options.heartbeat ?? null,
    nextSeq: 0,
    nextHandler: 0,
    conn: { status: 'connecting' }
  } as const;
  if (options.role === 'parent') {
    const state: ParentState = {
      ...common,
      role: 'parent',
      accepted: null,
      nextTransport: 1,
      pin: options.pin ?? false,
      pinned: null
    };
    return [state, [arm(HANDSHAKE, state.handshakeTimeout)]];
  }
  const state: ChildState = {
    ...common,
    role: 'child',
    connectRetryInterval: options.connectRetryInterval,
    maxAttempts: options.maxAttempts ?? Number.POSITIVE_INFINITY,
    attempt: 1,
    sends: 0,
    suspended: false
  };
  return [state, startAttemptTimers(state)];
}

export function step(state: PeerState, event: PeerEvent): StepResult {
  switch (event.type) {
    case 'call':
      return onCall(
        state,
        event.ref,
        event.method,
        event.params,
        event.timeout
      );
    case 'notify':
      return onNotify(state, event.method, event.params);
    case 'treeSend':
      return onTreeSend(state, event.params);
    case 'abort':
      return onAbort(state, event.ref);
    case 'sendFailed':
      return onCallFailed(state, event.ref, 'transport');
    case 'dispose':
      return onDispose(state);
    case 'suspend':
      return onSuspend(state);
    case 'resume':
      return onResume(state);
    case 'received':
      return onReceived(state, event.transport, event.inbound);
    case 'handshakeReceived':
      return state.role === 'parent'
        ? onParentHandshake(state, event.inbound)
        : onChildHandshake(state, event.inbound, event.offered);
    case 'handlerSettled':
      return onHandlerSettled(state, event.handler, event.outcome);
    case 'timer':
      return onTimer(state, event.timer);
    case 'transportClosed':
      return onTransportClosed(state, event.transport);
    case 'endNoticed': {
      // HeartbeatTimeout(r), noticed by a released Web Lock instead of a
      // missing `$/ping` answer: for the model the peer is in `Heartbeat`.
      const conn = state.conn;
      if (
        conn.status !== 'connected' ||
        conn.session.transport !== event.transport
      ) {
        return [state, NO_EFFECTS];
      }
      return endSessionNoticed(state, conn);
    }
    default:
      exhaustive(event);
      return [state, NO_EFFECTS];
  }
}

// ---------------------------------------------------------------------------
// Caller side

/** `Call(r)` when connected; `CallWhileDisconnected(r)` otherwise (R5). */
function onCall(
  state: PeerState,
  ref: CallRef,
  method: string,
  params: JsonRpcParams | undefined,
  timeout: number
): StepResult {
  const conn = state.conn;
  if (conn.status !== 'connected') {
    // CallWhileDisconnected: reject at once, nothing sent, nothing kept.
    const kind: CallErrorKind =
      conn.status === 'closed' ? 'disposed' : 'connectionLost';
    return [state, [settleError(ref, kind)]];
  }
  const session = conn.session;
  // Refs are fresh by contract; a reused one is ignored rather than
  // letting two calls share one settlement.
  if (session.pending.some((call) => call.ref === ref)) {
    return [state, NO_EFFECTS];
  }
  if (isReservedMethod(method)) {
    return [state, [settleError(ref, 'protocol')]];
  }
  // Call
  const id = wireId(state);
  const next = withSession(
    { ...state, nextSeq: state.nextSeq + 1 },
    { ...session, pending: [...session.pending, { ref, id }] }
  );
  return [
    next,
    [
      send(session.transport, request(id, method, params)),
      arm({ kind: 'call', ref }, timeout)
    ]
  ];
}

/** Not modelled (fire-and-forget): sent while connected, dropped otherwise. */
function onNotify(
  state: PeerState,
  method: string,
  params: JsonRpcParams | undefined
): StepResult {
  if (state.conn.status !== 'connected' || isReservedMethod(method)) {
    return [state, NO_EFFECTS];
  }
  return [
    state,
    [send(state.conn.session.transport, notification(method, params))]
  ];
}

/**
 * A window-tree message (`WindowTree.tla`, not `Iwpc.tla`): like a
 * notification, sent on the current session only. The tree model assumes
 * of the session only what `Iwpc.tla` proves: in-order delivery and nothing
 * read after the end is noticed (E1).
 */
function onTreeSend(state: PeerState, params: JsonRpcParams): StepResult {
  if (state.conn.status !== 'connected') return [state, NO_EFFECTS];
  return [
    state,
    [
      send(
        state.conn.session.transport,
        notification(ReservedMethod.Tree, params)
      )
    ]
  ];
}

/** `CallAbort(r, k)`: reject locally, send `$/cancel`. */
function onAbort(state: PeerState, ref: CallRef): StepResult {
  const conn = state.conn;
  if (conn.status !== 'connected') return [state, NO_EFFECTS];
  const session = conn.session;
  const call = session.pending.find((c) => c.ref === ref);
  if (call === undefined) return [state, NO_EFFECTS];
  return [
    withSession(state, {
      ...session,
      pending: session.pending.filter((c) => c !== call)
    }),
    [
      clear({ kind: 'call', ref }),
      settleError(ref, 'aborted'),
      send(
        session.transport,
        notification(ReservedMethod.Cancel, { id: call.id })
      )
    ]
  ];
}

/**
 * `CallTimeout(r, k)`: reject locally and, like an abort, send `$/cancel` so
 * the callee's handler stops (R17). Also `sendFailed`, a refinement with the
 * same shape and another error kind, which sends nothing (the transport just
 * refused a message).
 */
function onCallFailed(
  state: PeerState,
  ref: CallRef,
  kind: 'timeout' | 'transport'
): StepResult {
  const conn = state.conn;
  if (conn.status !== 'connected') return [state, NO_EFFECTS];
  const session = conn.session;
  const call = session.pending.find((c) => c.ref === ref);
  if (call === undefined) return [state, NO_EFFECTS];
  return [
    withSession(state, {
      ...session,
      pending: session.pending.filter((c) => c !== call)
    }),
    kind === 'timeout'
      ? [
          settleError(ref, kind),
          send(
            session.transport,
            notification(ReservedMethod.Cancel, { id: call.id })
          )
        ]
      : [clear({ kind: 'call', ref }), settleError(ref, kind)]
  ];
}

/** `RecvResponse(r, g)`, success or failure, and the `$/ping` answer. */
function onResponse(
  state: PeerState,
  conn: Connected,
  message: Extract<ParsedMessage, { kind: 'success' | 'failure' }>
): StepResult {
  const session = conn.session;
  const id = message.id;
  if (id === null) {
    return [state, [protocolError('nullIdFailure', message)]];
  }
  if (session.ping !== null && id === session.ping) {
    if (message.kind === 'success' && message.result === null) {
      const heartbeat = state.heartbeat;
      return [
        withSession(state, { ...session, ping: null }),
        heartbeat === null
          ? NO_EFFECTS
          : [arm(HEARTBEAT_TIMEOUT, heartbeat.timeout)]
      ];
    }
    // An invalid answer is no answer: the ping stays out, no new one is
    // sent, and the heartbeat timeout runs on (#82, finding 3).
    return [state, [protocolError('invalidPong', message)]];
  }
  const call = session.pending.find((c) => c.id === id);
  // An unknown, late or duplicate id is ignored (NoStaleDelivery).
  if (call === undefined) return [state, NO_EFFECTS];
  const next = withSession(state, {
    ...session,
    pending: session.pending.filter((c) => c !== call)
  });
  const outcome: PeerEffect =
    message.kind === 'success'
      ? {
          type: 'settle',
          ref: call.ref,
          outcome: { ok: true, result: message.result }
        }
      : {
          type: 'settle',
          ref: call.ref,
          outcome: {
            ok: false,
            kind: errorKindForCode(message.error.code),
            error: message.error
          }
        };
  return [next, [clear({ kind: 'call', ref: call.ref }), outcome]];
}

/** Which rejection a JSON-RPC error code becomes (the design's table). */
export function errorKindForCode(code: number): CallErrorKind {
  switch (code) {
    case ErrorCode.MethodNotFound:
      return 'methodNotFound';
    case ErrorCode.InvalidParams:
      return 'invalidParams';
    case ErrorCode.ParseError:
    case ErrorCode.InvalidRequest:
      return 'protocol';
    default:
      return 'remote';
  }
}

// ---------------------------------------------------------------------------
// Callee side

/** `RecvRequest(r, g)` (and `$/ping`, answered at once). */
function onRequest(
  state: PeerState,
  conn: Connected,
  message: Extract<ParsedMessage, { kind: 'request' }>
): StepResult {
  const session = conn.session;
  if (message.method === ReservedMethod.Ping) {
    return [state, [send(session.transport, success(message.id, null))]];
  }
  if (isReservedMethod(message.method)) {
    return [
      state,
      [
        protocolError('unexpectedMethod', message),
        send(
          session.transport,
          failure(message.id, ErrorCode.MethodNotFound, 'Method not found')
        )
      ]
    ];
  }
  // RecvRequestRepeated (R12): a request whose id already ran in this
  // session would run twice (RunOnce) and be answered twice (AnswerOnce).
  if (
    session.seen.includes(message.id) ||
    session.handlers.some((h) => h.id === message.id)
  ) {
    return [state, [protocolError('duplicateRequestId', message)]];
  }
  // RecvRequest
  const ref = state.nextHandler;
  const seen =
    session.seen.length < REQUEST_MEMORY
      ? [...session.seen, message.id]
      : [...session.seen.slice(1), message.id];
  const next = withSession(
    { ...state, nextHandler: ref + 1 },
    {
      ...session,
      seen,
      handlers: [...session.handlers, { ref, id: message.id, aborted: false }]
    }
  );
  return [
    next,
    [
      {
        type: 'startHandler',
        handler: ref,
        method: message.method,
        params: message.params
      }
    ]
  ];
}

/** `RecvCancel(r, g)`: abort that handler's signal once, else no-op (R11). */
function onCancel(
  state: PeerState,
  conn: Connected,
  message: Extract<ParsedMessage, { kind: 'notification' }>
): StepResult {
  const id = readCancelId(message.params);
  if (id === undefined) {
    return [state, [protocolError('invalidCancel', message)]];
  }
  const session = conn.session;
  const handler = session.handlers.find((h) => h.id === id && !h.aborted);
  if (handler === undefined) return [state, NO_EFFECTS];
  return [
    withSession(state, {
      ...session,
      handlers: session.handlers.map((h) =>
        h === handler ? { ...h, aborted: true } : h
      )
    }),
    [{ type: 'abortHandler', handler: handler.ref }]
  ];
}

/**
 * `HandlerSettles(r)`: the one response for the request (R6), `-32001` when
 * it was cancelled. A handler forgotten because its session ended is a
 * no-op: nothing is sent for it.
 */
function onHandlerSettled(
  state: PeerState,
  ref: HandlerRef,
  outcome: HandlerOutcome
): StepResult {
  const conn = state.conn;
  if (conn.status !== 'connected') return [state, NO_EFFECTS];
  const session = conn.session;
  const handler = session.handlers.find((h) => h.ref === ref);
  if (handler === undefined) return [state, NO_EFFECTS];
  const response = handler.aborted
    ? failure(handler.id, ErrorCode.Cancelled, 'Request cancelled')
    : responseFor(handler.id, outcome);
  return [
    withSession(state, {
      ...session,
      handlers: session.handlers.filter((h) => h !== handler)
    }),
    [send(session.transport, response)]
  ];
}

function responseFor(id: JsonRpcId, outcome: HandlerOutcome): JsonRpcMessage {
  // A handler that returned nothing answers `null`: a JSON-RPC response
  // needs its `result` member, and JSON drops one that is `undefined` (#40).
  if (outcome.ok) return success(id, outcome.result ?? null);
  switch (outcome.kind) {
    case 'methodNotFound':
      return failure(id, ErrorCode.MethodNotFound, 'Method not found');
    case 'invalidParams':
      return failure(id, ErrorCode.InvalidParams, 'Invalid params', {
        issues: outcome.issues
      });
    case 'threw':
      return failure(id, ErrorCode.HandlerError, outcome.message, {
        name: outcome.name
      });
    default:
      exhaustive(outcome);
      return failure(id, ErrorCode.InternalError, 'Internal error');
  }
}

// ---------------------------------------------------------------------------
// Session messages

/**
 * A session message. `RecvStale(r, g)` unless it came from the current
 * transport while connected (R2); then one of `RecvRequest`,
 * `RecvResponse`, `RecvCancel`, `RecvBye`, or a refinement (`$/ping`, user
 * notifications, invalid messages).
 */
function onReceived(
  state: PeerState,
  transport: TransportId,
  inbound: Inbound
): StepResult {
  const conn = state.conn;
  const acceptable =
    conn.status === 'connected' && conn.session.transport === transport;
  if (!inbound.ok) {
    // Invalid messages never change state. Only an invalid request on the
    // current session is answered.
    const effects: PeerEffect[] = [
      protocolError('invalidMessage', inbound.error)
    ];
    if (acceptable && inbound.request) {
      effects.push(
        send(
          transport,
          failure(inbound.error.id, inbound.error.code, inbound.error.message)
        )
      );
    }
    return [state, effects];
  }
  const message = inbound.message;
  // RecvReady: the child took the transport this parent offered (R20).
  if (
    state.role === 'parent' &&
    offeredOf(conn) === transport &&
    message.kind === 'notification' &&
    message.method === ReservedMethod.Ready
  ) {
    return onReady(state, transport);
  }
  // RecvStale
  if (!acceptable) return [state, NO_EFFECTS];
  switch (message.kind) {
    case 'request':
      return onRequest(state, conn, message);
    case 'success':
    case 'failure':
      return onResponse(state, conn, message);
    case 'notification':
      switch (message.method) {
        case ReservedMethod.Cancel:
          return onCancel(state, conn, message);
        case ReservedMethod.Bye:
          return onBye(state, conn, read(message.params, 'suspended') === true);
        case ReservedMethod.Tree:
          return [state, [{ type: 'deliverTree', params: message.params }]];
        default:
          if (isReservedMethod(message.method)) {
            return [state, [protocolError('unexpectedMethod', message)]];
          }
          return [
            state,
            [
              {
                type: 'deliverNotification',
                method: message.method,
                params: message.params
              }
            ]
          ];
      }
    default:
      exhaustive(message);
      return [state, NO_EFFECTS];
  }
}

/**
 * `RecvReady(g)`: the parent's offered transport is now its session, and
 * the parent is connected (R20).
 */
function onReady(state: ParentState, transport: TransportId): StepResult {
  const was = state.conn.status;
  const next: ParentState = {
    ...state,
    conn: { status: 'connected', session: newSession(transport) }
  };
  return [
    next,
    [
      ...(was === 'connecting' ? [clear(HANDSHAKE)] : []),
      ...startSessionTimers(next),
      stateChanged('connected')
    ]
  ];
}

// ---------------------------------------------------------------------------
// Session end

/**
 * The model's `EndSession(r, how)`: every pending call rejected with `how`,
 * every handler whose signal has not fired aborted (R11), the session's
 * timers cleared, its transport closed. The caller picks the next state.
 */
function endSession(
  conn: Connected,
  how: 'connectionLost' | 'disposed',
  heartbeat: boolean
): PeerEffect[] {
  const session = conn.session;
  const effects: PeerEffect[] = [];
  if (heartbeat) effects.push(clear(HEARTBEAT), clear(HEARTBEAT_TIMEOUT));
  for (const call of session.pending) {
    effects.push(clear({ kind: 'call', ref: call.ref }));
    effects.push(settleError(call.ref, how));
  }
  for (const handler of session.handlers) {
    if (!handler.aborted) {
      effects.push({ type: 'abortHandler', handler: handler.ref });
    }
  }
  effects.push({ type: 'closeTransport', transport: session.transport });
  return effects;
}

/**
 * `RecvBye(r, g)`. A final `$/bye`: the parent goes `reconnecting` (a
 * pinned one `closed`, R14), the child `closed` (R9). A suspended one (the
 * other page went into the back/forward cache, R13): the parent goes
 * `reconnecting`, the child starts a new attempt.
 */
function onBye(
  state: PeerState,
  conn: Connected,
  suspended: boolean
): StepResult {
  const effects = endSession(conn, 'connectionLost', state.heartbeat !== null);
  if (state.role === 'parent') {
    if (state.pin && !suspended) {
      effects.push(stateChanged('closed', 'bye'));
      return [closed(state), effects];
    }
    effects.push(stateChanged('reconnecting'));
    return [{ ...state, conn: { status: 'reconnecting' } }, effects];
  }
  if (suspended) return newAttempt(state, effects);
  effects.push(stateChanged('closed', 'bye'));
  return [closed(state), effects];
}

/**
 * `Suspend(r)`: `pagehide` with `persisted` (R13). A connected peer sends
 * `$/bye` with `suspended: true` and ends its session (the parent goes
 * `reconnecting`, the child too, with no attempt running); a handshaking
 * child stops its attempt. Nothing of a session survives the freeze.
 */
function onSuspend(state: PeerState): StepResult {
  const conn = state.conn;
  switch (conn.status) {
    case 'closed':
      return [state, NO_EFFECTS];
    case 'connected': {
      const effects: PeerEffect[] = [
        send(
          conn.session.transport,
          notification(ReservedMethod.Bye, { suspended: true })
        ),
        ...endSession(conn, 'connectionLost', state.heartbeat !== null),
        stateChanged('reconnecting')
      ];
      return state.role === 'parent'
        ? [{ ...state, conn: { status: 'reconnecting' } }, effects]
        : [
            { ...state, suspended: true, conn: { status: 'reconnecting' } },
            effects
          ];
    }
    case 'connecting':
    case 'reconnecting':
      // The parent waits as it is; its handshake timer (if any) fires after
      // the page is restored. A transport it offered is given up, with a
      // suspended `$/bye` in case the child already took it (R13, R20).
      if (state.role === 'parent') {
        const offered = conn.offered;
        if (offered === undefined) return [state, NO_EFFECTS];
        return [
          { ...state, conn: { status: conn.status } },
          withdraw(offered, true)
        ];
      }
      if (state.suspended) return [state, NO_EFFECTS];
      return [{ ...state, suspended: true }, clearAttemptTimers(state)];
    default:
      exhaustive(conn);
      return [state, NO_EFFECTS];
  }
}

/**
 * `Resume(r)`: `pageshow` with `persisted` (R13). A suspended child starts
 * a new attempt with a new id (the parent may have accepted the old one
 * while this page was frozen); everything else is unchanged.
 */
function onResume(state: PeerState): StepResult {
  if (state.role !== 'child' || !state.suspended) return [state, NO_EFFECTS];
  return nextAttempt({ ...state, suspended: false }, [], null);
}

/** `Dispose(r)`: `$/bye` if connected, reject all, abort all, close. */
function onDispose(state: PeerState): StepResult {
  const conn = state.conn;
  const effects: PeerEffect[] = [];
  switch (conn.status) {
    case 'closed':
      return [state, NO_EFFECTS];
    case 'connected':
      effects.push(
        send(conn.session.transport, notification(ReservedMethod.Bye)),
        ...endSession(conn, 'disposed', state.heartbeat !== null)
      );
      break;
    case 'connecting':
    case 'reconnecting':
      if (conn.offered !== undefined) {
        effects.push(...withdraw(conn.offered, false));
      }
      effects.push(...clearAttemptTimers(state));
      break;
    default:
      exhaustive(conn);
      return [state, NO_EFFECTS];
  }
  effects.push(stateChanged('closed', 'disposed'));
  return [closed(state), effects];
}

/**
 * `TransportClosed(r)` and `HeartbeatTimeout(r)`, i.e. the model's
 * `LoseSession(r)`: the parent waits in `reconnecting`, the child starts a
 * new attempt (R10).
 */
function loseSession(state: PeerState, conn: Connected): StepResult {
  const effects = endSession(conn, 'connectionLost', state.heartbeat !== null);
  if (state.role === 'parent') {
    effects.push(stateChanged('reconnecting'));
    return [{ ...state, conn: { status: 'reconnecting' } }, effects];
  }
  return newAttempt(state, effects);
}

function onTransportClosed(
  state: PeerState,
  transport: TransportId
): StepResult {
  const conn = state.conn;
  if (conn.status !== 'connected' || conn.session.transport !== transport) {
    return [state, NO_EFFECTS];
  }
  return loseSession(state, conn);
}

/**
 * The model's `NewAttempt`: a fresh `$/connect` attempt, or `closed` when
 * `maxAttempts` is spent. Entered from `connected`.
 */
function newAttempt(state: ChildState, effects: PeerEffect[]): StepResult {
  return nextAttempt(
    { ...state, conn: { status: 'reconnecting' } },
    effects,
    stateChanged('reconnecting')
  );
}

/**
 * The model's `NextAttempt`: attempt + 1 with `state`'s status (reported by
 * `change` after the attempt's timers, if it changed), or `closed` when
 * `maxAttempts` is spent.
 */
function nextAttempt(
  state: ChildState,
  effects: PeerEffect[],
  change: PeerEffect | null
): StepResult {
  if (state.attempt < state.maxAttempts) {
    const next: ChildState = {
      ...state,
      attempt: state.attempt + 1,
      sends: 0
    };
    effects.push(...startAttemptTimers(next));
    if (change !== null) effects.push(change);
    return [next, effects];
  }
  effects.push(stateChanged('closed', 'attemptsExhausted'));
  return [closed(state), effects];
}

/**
 * The closed state. A closed peer is one state, as in the model: nothing
 * of a back/forward-cache suspension survives it.
 */
function closed<S extends PeerState>(state: S): S {
  return state.role === 'child'
    ? { ...state, suspended: false, conn: { status: 'closed' } }
    : { ...state, conn: { status: 'closed' } };
}

// ---------------------------------------------------------------------------
// Handshake

/**
 * `"<epoch>:c<attempt>"`: the id of the child's current `$/connect` (R3).
 * The `c` keeps it apart from request ids, `"<epoch>:<n>"` (R16): over
 * `iwpc.connect` one transport carries both, and the child tells a
 * `$/connect` result from a response by its id alone.
 */
export function connectId(state: ChildState): string {
  return `${state.epoch}:c${state.attempt}`;
}

/** `ConnectRetry`: post the current attempt's `$/connect` (again). */
function onConnectRetry(state: PeerState): StepResult {
  if (state.role !== 'child' || !isHandshaking(state) || state.suspended) {
    return [state, NO_EFFECTS];
  }
  const next: ChildState = { ...state, sends: state.sends + 1 };
  return [
    next,
    [
      {
        type: 'sendHandshake',
        message: request(connectId(state), ReservedMethod.Connect, {
          protocol: PROTOCOL_VERSION,
          epoch: state.epoch
        })
      },
      arm(CONNECT_RETRY, connectRetryDelay(next))
    ]
  ];
}

/** The longest wait between two posts of one `$/connect` attempt. */
export const MAX_CONNECT_RETRY_INTERVAL = 1_000;

/**
 * The wait before the next post of the current attempt: the interval,
 * doubled for every post after the first, at most
 * `MAX_CONNECT_RETRY_INTERVAL` (or the interval, if that is longer). A
 * child whose parent is gone for good keeps one attempt per handshake
 * timeout (R19) and does not post ten times a second for ever (#82,
 * finding 9); a parent that is back (a reload) is found within that cap.
 * Durations are not in the model: this changes when a `ConnectRetry`
 * fires, not which actions there are.
 */
export function connectRetryDelay(state: ChildState): number {
  const cap = Math.max(state.connectRetryInterval, MAX_CONNECT_RETRY_INTERVAL);
  return Math.min(
    state.connectRetryInterval * 2 ** Math.max(0, state.sends - 1),
    cap
  );
}

/** `ChildHandshakeTimeout` / `ParentHandshakeTimeout` (R4). */
function onHandshakeTimeout(state: PeerState): StepResult {
  const handshaking =
    state.role === 'child'
      ? isHandshaking(state) && !state.suspended
      : state.conn.status === 'connecting';
  if (!handshaking) return [state, NO_EFFECTS];
  // A child that was connected keeps looking for its parent: a new attempt
  // (new id) for every handshake timeout, up to `maxAttempts` (R19).
  if (state.role === 'child' && state.conn.status === 'reconnecting') {
    return nextAttempt(state, [clear(CONNECT_RETRY)], null);
  }
  const effects: PeerEffect[] =
    state.role === 'child' ? [clear(CONNECT_RETRY)] : [];
  // A parent tells the child it offered a transport to, if the child took
  // it, that there is no session after all (R20).
  const offered = offeredOf(state.conn);
  if (offered !== undefined) effects.push(...withdraw(offered, false));
  effects.push(stateChanged('closed', 'handshakeTimeout'));
  return [closed(state), effects];
}

/**
 * Parent, handshake path: `RecvConnect(e)` for a `$/connect` whose id is not
 * the one accepted last; `RecvConnectDuplicate(e)` for that id or while
 * closed (R3).
 */
function onParentHandshake(state: ParentState, inbound: Inbound): StepResult {
  if (!inbound.ok) {
    return [state, [protocolError('invalidMessage', inbound.error)]];
  }
  const message = inbound.message;
  if (message.kind !== 'request' || message.method !== ReservedMethod.Connect) {
    return [state, [protocolError('unexpectedMessage', message)]];
  }
  if (!isProtocolHello(message.params)) {
    return [state, [protocolError('invalidConnect', message)]];
  }
  // RecvConnectDuplicate: closed, a retry of the accepted id, or (pinned,
  // R14) another child page than the one this parent serves.
  const childEpoch = read(message.params, 'epoch') as string;
  if (
    state.conn.status === 'closed' ||
    message.id === state.accepted ||
    (state.pin && state.pinned !== null && childEpoch !== state.pinned)
  ) {
    return [state, NO_EFFECTS];
  }
  // RecvConnect: end the session (R8), open a new transport (R1), reply,
  // and wait for the child's `$/ready` on it (R20). The transport it leaves
  // gets a suspended `$/bye`, so that a child still on it reconnects even if
  // the result that would heal it (R7) is lost.
  const conn = state.conn;
  const effects: PeerEffect[] = [];
  let status: 'connecting' | 'reconnecting';
  switch (conn.status) {
    case 'connected':
      effects.push(
        send(
          conn.session.transport,
          notification(ReservedMethod.Bye, { suspended: true })
        ),
        ...endSession(conn, 'connectionLost', state.heartbeat !== null),
        stateChanged('reconnecting')
      );
      status = 'reconnecting';
      break;
    case 'connecting':
    case 'reconnecting':
      if (conn.offered !== undefined) {
        effects.push(...withdraw(conn.offered, true));
      }
      status = conn.status;
      break;
    default:
      exhaustive(conn);
      return [state, NO_EFFECTS];
  }
  const transport = state.nextTransport;
  effects.push(
    { type: 'openTransport', transport, connectId: message.id },
    {
      type: 'sendHandshake',
      message: success(message.id, {
        protocol: PROTOCOL_VERSION,
        epoch: state.epoch
      }),
      transport
    }
  );
  const next: ParentState = {
    ...state,
    accepted: message.id,
    pinned: state.pin ? (state.pinned ?? childEpoch) : null,
    nextTransport: transport + 1,
    conn: { status, offered: transport }
  };
  return [next, effects];
}

/**
 * Child, handshake path: `RecvConnectResult` for the current attempt while
 * (re)connecting, `RecvConnectResultForeign` for another id while connected
 * (R7), `RecvConnectResultIgnored` otherwise.
 */
function onChildHandshake(
  state: ChildState,
  inbound: Inbound,
  offered: TransportId | undefined
): StepResult {
  if (!inbound.ok) {
    return [state, [protocolError('invalidMessage', inbound.error)]];
  }
  const message = inbound.message;
  if (message.kind !== 'success') {
    return [state, [protocolError('unexpectedMessage', message)]];
  }
  if (!isProtocolHello(message.result)) {
    return [state, [protocolError('invalidConnectResult', message)]];
  }
  const mine = message.id === connectId(state);
  const conn = state.conn;
  if (mine && isHandshaking(state) && !state.suspended) {
    if (offered === undefined) {
      return [state, [protocolError('invalidConnectResult', message)]];
    }
    // RecvConnectResult
    const next: ChildState = {
      ...state,
      conn: { status: 'connected', session: newSession(offered) }
    };
    return [
      next,
      [
        ...clearAttemptTimers(state),
        { type: 'openTransport', transport: offered, connectId: message.id },
        // Confirms the session to the parent (R20).
        send(offered, notification(ReservedMethod.Ready)),
        ...startSessionTimers(next),
        stateChanged('connected')
      ]
    ];
  }
  if (conn.status === 'connected') {
    // RecvConnectResultForeign: the parent (or a new parent page, which may
    // accept this attempt's id again) moved to another transport (R7).
    return newAttempt(
      state,
      endSession(conn, 'connectionLost', state.heartbeat !== null)
    );
  }
  // RecvConnectResultIgnored
  return [state, NO_EFFECTS];
}

// ---------------------------------------------------------------------------
// Timers

function onTimer(state: PeerState, timer: TimerId): StepResult {
  switch (timer.kind) {
    case 'call':
      return onCallFailed(state, timer.ref, 'timeout');
    case 'handshake':
      return onHandshakeTimeout(state);
    case 'connectRetry':
      return onConnectRetry(state);
    case 'heartbeat':
      return onHeartbeat(state);
    case 'heartbeatTimeout': {
      // HeartbeatTimeout(r): the other side may merely be slow (a long task,
      // a throttled page) and still connected; tell it the session is over
      // so that it reconnects too, also when it runs no heartbeat (R18).
      const conn = state.conn;
      if (conn.status !== 'connected' || state.heartbeat === null) {
        return [state, NO_EFFECTS];
      }
      return endSessionNoticed(state, conn);
    }
    default:
      exhaustive(timer);
      return [state, NO_EFFECTS];
  }
}

/**
 * `HeartbeatTimeout(r)`: the other side may merely be slow; `$/bye` with
 * `suspended: true` makes it end the session too, so the two reconnect.
 */
function endSessionNoticed(state: PeerState, conn: Connected): StepResult {
  const [next, effects] = loseSession(state, conn);
  return [
    next,
    [
      send(
        conn.session.transport,
        notification(ReservedMethod.Bye, { suspended: true })
      ),
      ...effects
    ]
  ];
}

/** Not modelled: send a `$/ping` unless one is still unanswered. */
function onHeartbeat(state: PeerState): StepResult {
  const conn = state.conn;
  const heartbeat = state.heartbeat;
  if (conn.status !== 'connected' || heartbeat === null) {
    return [state, NO_EFFECTS];
  }
  const rearm = arm(HEARTBEAT, heartbeat.interval);
  const session = conn.session;
  if (session.ping !== null) return [state, [rearm]];
  const id = wireId(state);
  return [
    withSession(
      { ...state, nextSeq: state.nextSeq + 1 },
      { ...session, ping: id }
    ),
    [send(session.transport, request(id, ReservedMethod.Ping)), rearm]
  ];
}

// ---------------------------------------------------------------------------
// Helpers

/** The transport a (re)connecting parent offered and waits on, if any. */
function offeredOf(conn: Connection): TransportId | undefined {
  return conn.status === 'connecting' || conn.status === 'reconnecting'
    ? conn.offered
    : undefined;
}

/** Give up an offered transport: a `$/bye` on it, then close it (R20). */
function withdraw(transport: TransportId, suspended: boolean): PeerEffect[] {
  return [
    send(
      transport,
      suspended
        ? notification(ReservedMethod.Bye, { suspended: true })
        : notification(ReservedMethod.Bye)
    ),
    { type: 'closeTransport', transport }
  ];
}

function isHandshaking(state: PeerState): boolean {
  return (
    state.conn.status === 'connecting' || state.conn.status === 'reconnecting'
  );
}

function newSession(transport: TransportId): Session {
  return { transport, pending: [], handlers: [], ping: null, seen: [] };
}

function withSession<S extends PeerState>(state: S, session: Session): S {
  return { ...state, conn: { status: 'connected', session } };
}

function wireId(state: PeerState): string {
  return `${state.epoch}:${state.nextSeq}`;
}

function startAttemptTimers(state: ChildState): PeerEffect[] {
  return [
    arm(HANDSHAKE, state.handshakeTimeout),
    // The first post of an attempt is a `ConnectRetry` too, at once.
    arm(CONNECT_RETRY, 0)
  ];
}

function clearAttemptTimers(state: PeerState): PeerEffect[] {
  return state.role === 'child'
    ? [clear(HANDSHAKE), clear(CONNECT_RETRY)]
    : [clear(HANDSHAKE)];
}

function startSessionTimers(state: PeerState): PeerEffect[] {
  const heartbeat = state.heartbeat;
  return heartbeat === null
    ? []
    : [
        arm(HEARTBEAT, heartbeat.interval),
        arm(HEARTBEAT_TIMEOUT, heartbeat.timeout)
      ];
}

function arm(timer: TimerId, ms: number): PeerEffect {
  return { type: 'armTimer', timer, ms };
}

function clear(timer: TimerId): PeerEffect {
  return { type: 'clearTimer', timer };
}

function send(transport: TransportId, message: JsonRpcMessage): PeerEffect {
  return { type: 'send', transport, message };
}

function settleError(ref: CallRef, kind: CallErrorKind): PeerEffect {
  return { type: 'settle', ref, outcome: { ok: false, kind } };
}

function stateChanged(
  status: PeerStatus,
  reason?: 'disposed' | 'bye' | 'handshakeTimeout' | 'attemptsExhausted'
): PeerEffect {
  return reason === undefined
    ? { type: 'stateChanged', status }
    : { type: 'stateChanged', status, reason };
}

function protocolError(
  reason: Extract<PeerEffect, { type: 'protocolError' }>['reason'],
  detail: unknown
): PeerEffect {
  return { type: 'protocolError', reason, detail };
}

/** Reads `key` of an untrusted value; `undefined` if anything throws. */
function read(value: unknown, key: string): unknown {
  try {
    if (typeof value !== 'object' || value === null) return undefined;
    if (Array.isArray(value)) return undefined;
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/** `{ protocol: 1, epoch: string }`: `$/connect` params and its result. */
function isProtocolHello(value: unknown): boolean {
  return (
    read(value, 'protocol') === PROTOCOL_VERSION &&
    typeof read(value, 'epoch') === 'string'
  );
}

function readCancelId(params: unknown): JsonRpcId | undefined {
  const id = read(params, 'id');
  return typeof id === 'string' ||
    (typeof id === 'number' && Number.isFinite(id))
    ? id
    : undefined;
}
