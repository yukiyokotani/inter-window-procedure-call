/**
 * Bounded exhaustive explorer: the real `step` of a parent and of a child,
 * composed with a simulated environment that offers exactly the environment
 * actions of `packages/iwpc/spec/Iwpc.tla`, searched breadth-first.
 *
 * World = parent `PeerState` + child `PeerState` + what the shell and the
 * browser hold: links (one per session transport) with per-direction FIFO
 * queues, the handshake path, the armed timers (tracked from the effects,
 * never derived from the state), and ghost variables for the properties
 * (call outcomes, handler aborts, answers), which are updated from the
 * effects `step` returns. The model's variables map onto it one to one:
 *
 *   epoch, pageAlive, sends, open, hs, hsBack, chan, nextUid, aborts,
 *   answers, loud, faults      -> World fields of the same name
 *   st, link                   -> status() / currentTransport() of each state
 *   calls                      -> World.calls (ghost; checked against the state's pending calls)
 *   handlers                   -> the state's running handlers + World.handlers (their uids)
 *   issued, attempt, accepted, nextLink -> nextSeq, attempt, accepted, nextTransport
 *
 * Timers fire whenever armed, except that `connectRetry` respects
 * `MaxSends` and the heartbeat tick is withheld unless `pings` > 0 (the
 * `$/ping` exchange is not in the model).
 */
import { ReservedMethod, parseMessage } from '../../wire';
import type { JsonRpcMessage } from '../../wire';
import {
  armedTimers,
  currentTransport,
  pendingCallCount,
  status,
  timerKey
} from '../selectors';
import { initialState, step } from '../step';
import type {
  CallOutcome,
  ChildOptions,
  HandlerRef,
  Inbound,
  ParentOptions,
  PeerEffect,
  PeerEvent,
  PeerState,
  Role,
  StepResult,
  TimerId,
  TransportId
} from '../types';
import { Graph } from './graph';

export type Bounds = {
  readonly maxEpoch: number;
  readonly maxAttempts: number;
  readonly maxSends: number;
  readonly parentCalls: number;
  readonly childCalls: number;
  readonly maxFaults: number;
  /** Which peers run the heartbeat (model `Heartbeat`): both, none or one role. */
  readonly heartbeat: boolean | Role;
  /** Parent page loads (model `MaxParentEpoch`); default 1. */
  readonly maxParentEpoch?: number;
  /** Back/forward-cache freezes in all (model `MaxFreezes`); default 0. */
  readonly maxFreezes?: number;
  /** The parent pins its first child page (model `PinChild`); default false. */
  readonly pin?: boolean;
};

export type Step = (state: PeerState, event: PeerEvent) => StepResult;

/** The two `step` functions under test (a mutant wraps them). */
export type Machine = { readonly parent: Step; readonly child: Step };

export const INVARIANTS = [
  'TypeOK',
  'SettleOnce',
  'NoStaleDelivery',
  'ClosedIsQuiet',
  'SessionIsolation',
  'SingleTransport',
  'CancelIsSafe',
  'AnswerOnce',
  'RunOnce',
  'SuspendIsQuiet',
  'PinnedToFirstPage',
  'IdSpaces',
  /** The code agrees with itself and with the model's abstractions (timers, effects vs state). */
  'Conformance'
] as const;
export const LIVENESS = [
  'EventualSettle',
  'HandshakeConverges',
  'GiveUpReachesHandler'
] as const;

export type Property = (typeof INVARIANTS)[number] | (typeof LIVENESS)[number];

export type ExploreOptions = {
  readonly bounds: Bounds;
  readonly machine?: Machine;
  /** The draft design's one shared session channel (`MutantSharedChannel`). */
  readonly sharedChannel?: boolean;
  /** `$/ping`s each side may send per session; 0 (default) = the model. */
  readonly pings?: number;
  /** Properties to check; default all. */
  readonly check?: readonly Property[];
  /** Stop as soon as this invariant is violated. */
  readonly stopOn?: Property;
  /** Abort when more states than this were found. */
  readonly stateLimit?: number;
  /**
   * When the heartbeat timeout may fire: whenever armed (default; a slow
   * answer makes it fire spuriously), or only when the other side is not on
   * this link (the model before the spurious firing was added).
   */
  readonly heartbeatTimeout?: 'armed' | 'lost';
  /** Diagnostics: sees every distinct world once. */
  readonly observe?: (world: World) => void;
};

export type Violation = {
  readonly trace: readonly string[];
  readonly detail: string;
};

export type Report = {
  /** Distinct worlds (code states + environment). */
  readonly states: number;
  /**
   * Distinct images of the worlds under the refinement mapping onto the
   * model's variables ({@link modelKey}): comparable to TLC's count.
   */
  readonly modelStates: number;
  /** Distinct worlds once the handler-ref counter is masked out. */
  readonly statesWithoutHandlerCounter: number;
  readonly edges: number;
  readonly depth: number;
  readonly seconds: number;
  readonly complete: boolean;
  readonly violations: ReadonlyMap<Property, Violation>;
};

// ---------------------------------------------------------------------------
// World

type R = 0 | 1;
const PARENT: R = 0;
const CHILD: R = 1;
const ROLES: readonly R[] = [PARENT, CHILD];
const roleName = (r: R): Role => (r === PARENT ? 'parent' : 'child');
const other = (r: R): R => (r === PARENT ? CHILD : PARENT);

type Msg = { readonly inbound: Inbound; readonly uid: number };
type Back = { readonly inbound: Inbound; readonly transport: TransportId };
type How = 'none' | 'ok' | 'timeout' | 'abort' | 'lost' | 'disposed';
type GhostCall = {
  readonly st: 'idle' | 'pending' | 'settled';
  readonly id: string;
  readonly uid: number;
  readonly sess: number;
  readonly how: How;
  readonly resp: number;
  readonly n: number;
};
type GhostHandler = {
  readonly ref: HandlerRef;
  readonly uid: number;
  readonly sess: number;
  readonly aborted: boolean;
};
type Pair<T> = readonly [T, T];

export type World = {
  readonly parent: PeerState;
  readonly child: PeerState;
  readonly epoch: number;
  readonly alive: boolean;
  readonly pepoch: number;
  readonly frozen: Pair<boolean>;
  readonly freezes: number;
  /** Links whose port the live child page has taken (sorted). */
  readonly held: readonly number[];
  readonly sends: number;
  readonly open: readonly number[];
  readonly hs: readonly (readonly Inbound[])[];
  readonly hsBack: readonly Back[];
  /** `chan[g - 1][r]`: in flight to role `r` on link `g`. */
  readonly chan: readonly Pair<readonly Msg[]>[];
  readonly nextUid: number;
  readonly calls: Pair<readonly GhostCall[]>;
  readonly handlers: Pair<readonly GhostHandler[]>;
  readonly aborts: readonly number[];
  readonly answers: readonly number[];
  readonly runs: readonly number[];
  readonly loud: Pair<boolean>;
  readonly faults: number;
  /** Armed timer keys per role, sorted. */
  readonly timers: Pair<readonly string[]>;
  readonly pings: Pair<number>;
  /** (pin) Epoch of the first child page the parent page accepted; 0 = none. */
  readonly firstPage: number;
  /** The live child page closed itself while reconnecting (model `quit`). */
  readonly quit: boolean;
  /** Lost session messages, `"<link>:<type>"`, sorted (model `lostOn`). */
  readonly lostOn: readonly string[];
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Draft = Mutable<
  Omit<
    World,
    | 'calls'
    | 'handlers'
    | 'loud'
    | 'timers'
    | 'pings'
    | 'chan'
    | 'hs'
    | 'aborts'
    | 'answers'
    | 'runs'
    | 'hsBack'
    | 'frozen'
    | 'held'
  >
> & {
  calls: [GhostCall[], GhostCall[]];
  handlers: [GhostHandler[], GhostHandler[]];
  loud: [boolean, boolean];
  timers: [string[], string[]];
  pings: [number, number];
  chan: [Msg[], Msg[]][];
  hs: Inbound[][];
  aborts: number[];
  answers: number[];
  runs: number[];
  hsBack: Back[];
  frozen: [boolean, boolean];
  held: number[];
};

function draft(w: World): Draft {
  return {
    ...w,
    open: [...w.open],
    hs: w.hs.map((q) => [...q]),
    hsBack: [...w.hsBack],
    chan: w.chan.map(([a, b]) => [[...a], [...b]]),
    calls: [[...w.calls[0]], [...w.calls[1]]],
    handlers: [[...w.handlers[0]], [...w.handlers[1]]],
    aborts: [...w.aborts],
    answers: [...w.answers],
    runs: [...w.runs],
    frozen: [w.frozen[0], w.frozen[1]],
    held: [...w.held],
    loud: [w.loud[0], w.loud[1]],
    timers: [[...w.timers[0]], [...w.timers[1]]],
    pings: [w.pings[0], w.pings[1]]
  };
}

const NO_CALL: GhostCall = {
  st: 'idle',
  id: '',
  uid: 0,
  sess: 0,
  how: 'none',
  resp: 0,
  n: 0
};

const CALL_TIMEOUT = 1000;
const DISCONNECTED_REF = -1;

/** Whether role `role` runs the heartbeat under `bounds` (`r \\in Heartbeat`). */
function beats(bounds: Bounds, role: Role): boolean {
  return bounds.heartbeat === true || bounds.heartbeat === role;
}

function parentOptions(bounds: Bounds, pepoch: number): ParentOptions {
  return {
    role: 'parent',
    epoch: `p${pepoch}`,
    pin: bounds.pin ?? false,
    handshakeTimeout: 5000,
    heartbeat: beats(bounds, 'parent')
      ? { interval: 100, timeout: 300 }
      : undefined
  };
}

function childOptions(bounds: Bounds, epoch: number): ChildOptions {
  return {
    role: 'child',
    epoch: `c${epoch}`,
    handshakeTimeout: 5000,
    connectRetryInterval: 50,
    maxAttempts: bounds.maxAttempts,
    heartbeat: beats(bounds, 'child')
      ? { interval: 100, timeout: 300 }
      : undefined
  };
}

function toInbound(message: JsonRpcMessage): Inbound {
  const parsed = parseMessage(message);
  return parsed.ok
    ? { ok: true, message: parsed.message }
    : { ok: false, error: parsed.error, request: parsed.error.request };
}

function stateOf(w: { parent: PeerState; child: PeerState }, r: R): PeerState {
  return r === PARENT ? w.parent : w.child;
}

/**
 * The model's `link[r]`: the session transport, or the one a (re)connecting
 * parent offered and waits on for `$/ready` (R20).
 */
function link(state: PeerState): number {
  const conn = state.conn;
  return (
    currentTransport(state) ??
    (conn.status === 'connecting' || conn.status === 'reconnecting'
      ? conn.offered
      : undefined) ??
    0
  );
}

// Fairness groups (the model's Fairness conjuncts).
const G_DELIVER: Pair<number> = [0, 1];
const G_HANDSHAKE = 2;
const G_CONNECT_RETRY = 3;
const G_CHILD_HS_TIMEOUT = 4;
const G_PARENT_HS_TIMEOUT = 5;
const G_CALL_TIMEOUT: Pair<number> = [6, 7];
const G_HEARTBEAT: Pair<number> = [8, 9];
const GROUPS = 10;
const NONE = -1;

// ---------------------------------------------------------------------------
// Explorer

type Issue = readonly [Property, string];
type Ctx = {
  /** Ghost uid of the delivered session message (0 if none). */
  readonly msgUid: number;
  /** Link the delivered message travelled on (0 if none). */
  readonly link: number;
  /** Ghost uid for the request a `call` event sends. */
  readonly callUid: number;
};
const NO_CTX: Ctx = { msgUid: 0, link: 0, callUid: 0 };

type Successor = {
  readonly world: World;
  readonly group: number;
  readonly label: () => string;
  readonly issues: readonly Issue[];
};

const productionMachine: Machine = { parent: step, child: step };

export function explore(options: ExploreOptions): Report {
  const started = performance.now();
  const bounds = options.bounds;
  const machine = options.machine ?? productionMachine;
  const shared = options.sharedChannel ?? false;
  const pingBudget = options.pings ?? 0;
  const checked = new Set<Property>(
    options.check ?? [...INVARIANTS, ...LIVENESS]
  );
  const maxLinks = bounds.maxEpoch * bounds.maxAttempts * bounds.maxSends;
  const maxParentEpoch = bounds.maxParentEpoch ?? 1;
  const maxFreezes = bounds.maxFreezes ?? 0;
  const pin = bounds.pin ?? false;
  const maxUid =
    maxParentEpoch * bounds.parentCalls + bounds.maxEpoch * bounds.childCalls;
  const slots: Pair<number> = [bounds.parentCalls, bounds.childCalls];

  /**
   * `IdSpaces` (R16): per child page, the ids of the `$/connect` posts and of
   * the requests it sent, over the whole exploration. One `connect()`
   * transport carries both, so the two sets must never meet. Kept outside
   * the worlds: an id is a function of the page and its counter, so this
   * adds no state.
   */
  const childIds = new Map<
    string,
    { readonly connect: Set<string>; readonly requests: Set<string> }
  >();
  function noteChildId(
    page: string,
    kind: 'connect' | 'requests',
    id: string,
    issues: Issue[]
  ): void {
    let ids = childIds.get(page);
    if (ids === undefined) {
      ids = { connect: new Set(), requests: new Set() };
      childIds.set(page, ids);
    }
    ids[kind].add(id);
    const other = kind === 'connect' ? ids.requests : ids.connect;
    if (other.has(id)) {
      issues.push([
        'IdSpaces',
        `child page ${page}: id ${id} is both a $/connect id and a request id`
      ]);
    }
  }

  // --- transitions -------------------------------------------------------

  function post(d: Draft, g: number, to: R, msg: Msg): void {
    if (g < 1 || g > maxLinks) return;
    if (!shared && !d.open.includes(g)) return;
    const queues = d.chan[g - 1];
    if (queues !== undefined) queues[to].push(msg);
  }

  function setTimer(d: Draft, r: R, timer: TimerId, armed: boolean): void {
    const key = timerKey(timer);
    const keys = d.timers[r].filter((k) => k !== key);
    if (armed) keys.push(key);
    d.timers[r] = keys.sort();
  }

  /** Runs `event` through role `r`'s step and applies the effects. */
  function fire(
    w: World,
    r: R,
    event: PeerEvent,
    ctx: Ctx,
    d = draft(w)
  ): {
    world: World;
    issues: Issue[];
  } {
    const issues: Issue[] = [];
    const pre = stateOf(w, r);
    const [next, effects] = machine[roleName(r)](pre, event);
    if (r === PARENT) d.parent = next;
    else d.child = next;
    const preClosed = status(pre) === 'closed';
    let changes = 0;
    const preHandlers =
      pre.conn.status === 'connected' ? pre.conn.session.handlers : [];
    for (const effect of effects) {
      switch (effect.type) {
        case 'send': {
          if (preClosed) d.loud[r] = true;
          const message = effect.message;
          if (r === CHILD && 'method' in message && 'id' in message) {
            noteChildId(pre.epoch, 'requests', String(message.id), issues);
          }
          let uid = 0;
          if ('method' in message) {
            if ('id' in message && ctx.callUid > 0) {
              uid = ctx.callUid;
              const k = d.calls[r].findIndex((c) => c.st === 'idle');
              if (k < 0) issues.push(['Conformance', 'call beyond its slot']);
              else
                d.calls[r][k] = {
                  st: 'pending',
                  id: String(message.id),
                  uid,
                  sess: effect.transport,
                  how: 'none',
                  resp: 0,
                  n: 0
                };
            }
          } else if (message.id !== null) {
            const handler = preHandlers.find((h) => h.id === message.id);
            const ghost =
              handler === undefined
                ? undefined
                : d.handlers[r].find((h) => h.ref === handler.ref);
            if (ghost !== undefined) {
              uid = ghost.uid;
              d.answers[uid - 1] = (d.answers[uid - 1] ?? 0) + 1;
            }
          }
          if (isPing(message)) d.pings[r] += 1;
          post(d, effect.transport, other(r), {
            inbound: toInbound(message),
            uid
          });
          break;
        }
        case 'sendHandshake':
          if (preClosed) d.loud[r] = true;
          if (r === CHILD) {
            if ('id' in effect.message) {
              noteChildId(
                pre.epoch,
                'connect',
                String(effect.message.id),
                issues
              );
            }
            d.hs[d.epoch - 1]?.push(toInbound(effect.message));
          } else if (d.alive && !d.frozen[CHILD]) {
            d.hsBack.push({
              inbound: toInbound(effect.message),
              transport: effect.transport ?? 0
            });
          }
          break;
        case 'openTransport':
          if (preClosed) d.loud[r] = true;
          if (
            r === PARENT &&
            d.alive &&
            !d.frozen[CHILD] &&
            !d.open.includes(effect.transport)
          ) {
            d.open = [...d.open, effect.transport].sort((a, b) => a - b);
          }
          if (r === PARENT && pin && d.firstPage === 0) {
            d.firstPage = pageOf(effect.connectId);
          }
          if (r === CHILD && !d.held.includes(effect.transport)) {
            d.held = [...d.held, effect.transport].sort((a, b) => a - b);
          }
          break;
        case 'closeTransport':
          d.open = d.open.filter((g) => g !== effect.transport);
          break;
        case 'armTimer':
          setTimer(d, r, effect.timer, true);
          break;
        case 'clearTimer':
          setTimer(d, r, effect.timer, false);
          break;
        case 'settle': {
          const k = d.calls[r].findIndex(
            (c) => c.uid === effect.ref && c.st !== 'idle'
          );
          const call = d.calls[r][k];
          if (call === undefined) {
            if (effect.ref !== DISCONNECTED_REF) {
              issues.push([
                'Conformance',
                `settle of unknown call ${effect.ref}`
              ]);
            }
            break;
          }
          const how = howOf(effect.outcome);
          if (effect.outcome.ok && effect.outcome.result !== ctx.msgUid) {
            issues.push([
              'Conformance',
              'result payload is not the answer to this request'
            ]);
          }
          d.calls[r][k] = {
            ...call,
            st: 'settled',
            how,
            resp: how === 'ok' ? ctx.msgUid : 0,
            n: call.n + 1
          };
          break;
        }
        case 'startHandler':
          d.runs[ctx.msgUid - 1] = (d.runs[ctx.msgUid - 1] ?? 0) + 1;
          d.handlers[r].push({
            ref: effect.handler,
            uid: ctx.msgUid,
            sess: ctx.link,
            aborted: false
          });
          break;
        case 'abortHandler': {
          const k = d.handlers[r].findIndex((h) => h.ref === effect.handler);
          const handler = d.handlers[r][k];
          if (handler === undefined) {
            issues.push([
              'Conformance',
              `abort of unknown handler ${effect.handler}`
            ]);
            break;
          }
          d.aborts[handler.uid - 1] = (d.aborts[handler.uid - 1] ?? 0) + 1;
          d.handlers[r][k] = { ...handler, aborted: true };
          break;
        }
        case 'deliverTree':
        case 'deliverNotification':
          issues.push([
            'Conformance',
            `unexpected notification ${effect.type === 'deliverTree' ? ReservedMethod.Tree : effect.method}`
          ]);
          break;
        case 'protocolError':
          // A repeated request is the model's `RecvRequestRepeated` (R12);
          // the code reports it. Nothing else is expected here.
          if (effect.reason !== 'duplicateRequestId') {
            issues.push(['Conformance', `protocol error ${effect.reason}`]);
          }
          break;
        case 'stateChanged':
          changes += 1;
          // The model's `quit`: the child closed by its handshake timer
          // while reconnecting.
          if (
            r === CHILD &&
            effect.status === 'closed' &&
            effect.reason === 'handshakeTimeout' &&
            status(pre) === 'reconnecting'
          ) {
            d.quit = true;
          }
          if (effect.status !== status(next)) {
            issues.push([
              'Conformance',
              `stateChanged ${effect.status} but state is ${status(next)}`
            ]);
          }
          break;
        default:
          break;
      }
    }
    if ((status(pre) !== status(next) ? 1 : 0) !== changes) {
      issues.push([
        'Conformance',
        `${changes} stateChanged for ${status(pre)} -> ${status(next)}`
      ]);
    }
    // Handlers the state no longer tracks: answered now, or aborted and
    // forgotten (their late `handlerSettled` must be a no-op), else leaked.
    const live = new Set(
      next.conn.status === 'connected'
        ? next.conn.session.handlers.map((h) => h.ref)
        : []
    );
    d.handlers[r] = d.handlers[r].filter((h) => {
      if (live.has(h.ref)) return true;
      const answered =
        event.type === 'handlerSettled' && event.handler === h.ref;
      if (!answered && !h.aborted) {
        issues.push([
          status(next) === 'closed' ? 'ClosedIsQuiet' : 'SessionIsolation',
          `handler ${h.ref} forgotten without abort`
        ]);
      }
      if (!answered) {
        const [late, lateEffects] = machine[roleName(r)](next, {
          type: 'handlerSettled',
          handler: h.ref,
          outcome: { ok: true, result: h.uid }
        });
        if (late !== next || lateEffects.length > 0) {
          issues.push([
            'Conformance',
            `late handlerSettled ${h.ref} is not a no-op`
          ]);
        }
      }
      return false;
    });
    if (link(pre) !== link(next)) d.pings[r] = 0;
    if (r === CHILD && next.role === 'child' && pre.role === 'child') {
      if (next.attempt !== pre.attempt) d.sends = 0;
      // The child's own count of posts is the model's `sends`.
      if (next.sends !== d.sends) {
        issues.push([
          'Conformance',
          `child counts ${next.sends} posts, the model ${d.sends}`
        ]);
      }
    }
    // The model's timer abstraction, checked on the effects.
    const expected = armedTimers(next).map(timerKey).sort();
    if (expected.join() !== d.timers[r].join()) {
      issues.push([
        'Conformance',
        `armed [${d.timers[r].join()}] but state needs [${expected.join()}]`
      ]);
    }
    const codePending =
      next.conn.status === 'connected'
        ? next.conn.session.pending.map((c) => c.ref).sort((a, b) => a - b)
        : [];
    const ghostPending = d.calls[r]
      .filter((c) => c.st === 'pending')
      .map((c) => c.uid)
      .sort((a, b) => a - b);
    if (codePending.join() !== ghostPending.join()) {
      issues.push([
        'Conformance',
        `pending [${codePending.join()}] vs effects [${ghostPending.join()}]`
      ]);
    }
    return { world: d, issues };
  }

  function initialWorld(): World {
    const [parent, parentEffects] = initialState(parentOptions(bounds, 1));
    const [child, childEffects] = initialState(childOptions(bounds, 1));
    return {
      parent,
      child,
      epoch: 1,
      alive: true,
      pepoch: 1,
      frozen: [false, false],
      freezes: 0,
      held: [],
      sends: 0,
      open: [],
      hs: Array.from({ length: bounds.maxEpoch }, () => []),
      hsBack: [],
      chan: Array.from({ length: maxLinks }, () => [[], []]),
      nextUid: 1,
      calls: [
        Array.from({ length: slots[0] }, () => NO_CALL),
        Array.from({ length: slots[1] }, () => NO_CALL)
      ],
      handlers: [[], []],
      aborts: Array.from({ length: maxUid }, () => 0),
      answers: Array.from({ length: maxUid }, () => 0),
      runs: Array.from({ length: maxUid }, () => 0),
      loud: [false, false],
      faults: 0,
      timers: [timerKeys(parentEffects), timerKeys(childEffects)],
      pings: [0, 0],
      firstPage: 0,
      quit: false,
      lostOn: []
    };
  }

  function successors(w: World, stutterIssues: Issue[]): Successor[] {
    const out: Successor[] = [];
    const add = (
      group: number,
      label: () => string,
      result: { world: World; issues: readonly Issue[] }
    ): void => {
      out.push({ world: result.world, group, label, issues: result.issues });
    };
    for (const r of ROLES) {
      if (r === CHILD && !w.alive) continue;
      const name = roleName(r);
      const state = stateOf(w, r);
      const st = status(state);
      // Faults on messages to r (environment; also while r is frozen).
      w.chan.forEach((queues, i) => {
        const g = i + 1;
        const head = queues[r][0];
        if (head === undefined || w.faults >= bounds.maxFaults) return;
        if (r === CHILD && !shared && !w.held.includes(g)) return;
        const lost = draft(w);
        lost.chan[i]?.[r].shift();
        lost.faults += 1;
        const note = `${g}:${modelType(head.inbound)}`;
        if (!lost.lostOn.includes(note)) {
          lost.lostOn = [...lost.lostOn, note].sort();
        }
        add(
          NONE,
          () => `fault: ${describe(head.inbound)} to ${name} on link ${g} lost`,
          { world: lost, issues: [] }
        );
        if (isDuplicable(head)) {
          const dup = draft(w);
          dup.chan[i]?.[r].unshift(head);
          dup.faults += 1;
          add(
            NONE,
            () =>
              `fault: ${describe(head.inbound)} to ${name} on link ${g} duplicated`,
            { world: dup, issues: [] }
          );
        }
      });
      if (w.frozen[r]) {
        // Resume: pageshow with `persisted`.
        const d = draft(w);
        d.frozen[r] = false;
        add(
          NONE,
          () => `env: ${name} page restored from the back/forward cache`,
          fire(w, r, { type: 'resume' }, NO_CTX, d)
        );
        continue; // a frozen page runs nothing else
      }
      // Suspend: pagehide with `persisted`. The browser may close the
      // frozen page's ports.
      if (w.freezes < maxFreezes && st !== 'closed') {
        const d = draft(w);
        d.frozen[r] = true;
        d.freezes += 1;
        const result = fire(w, r, { type: 'suspend' }, NO_CTX, d);
        const g = link(state);
        const world: Draft = draft(result.world);
        world.open = world.open.filter((x) => x !== g);
        add(
          NONE,
          () => `env: ${name} page frozen into the back/forward cache`,
          { world, issues: result.issues }
        );
      }
      // Call / CallWhileDisconnected
      const issued = w.calls[r].filter((c) => c.st !== 'idle').length;
      if (st === 'connected') {
        if (issued < slots[r]) {
          const uid = w.nextUid;
          const d = draft(w);
          d.nextUid += 1;
          add(
            NONE,
            () => `${name}: call (uid ${uid})`,
            fire(
              w,
              r,
              { type: 'call', ref: uid, method: 'm', timeout: CALL_TIMEOUT },
              { ...NO_CTX, callUid: uid },
              d
            )
          );
        }
      } else {
        const [same, effects] = machine[name](state, {
          type: 'call',
          ref: DISCONNECTED_REF,
          method: 'm',
          timeout: CALL_TIMEOUT
        });
        const settle = effects[0];
        if (
          same !== state ||
          effects.length !== 1 ||
          settle?.type !== 'settle' ||
          settle.outcome.ok
        ) {
          stutterIssues.push([
            'Conformance',
            `${name}: call while ${st} is not an immediate rejection`
          ]);
        }
      }
      // CallAbort
      for (const call of w.calls[r]) {
        if (call.st !== 'pending') continue;
        add(
          NONE,
          () => `${name}: abort call uid ${call.uid}`,
          fire(w, r, { type: 'abort', ref: call.uid }, NO_CTX)
        );
      }
      // HandlerSettles
      for (const handler of w.handlers[r]) {
        add(
          NONE,
          () => `${name}: handler for uid ${handler.uid} settles`,
          fire(
            w,
            r,
            {
              type: 'handlerSettled',
              handler: handler.ref,
              outcome: { ok: true, result: handler.uid }
            },
            NO_CTX
          )
        );
      }
      // Deliver(r): only from a port r holds (the child: one it took).
      w.chan.forEach((queues, i) => {
        const g = i + 1;
        const queue = queues[r];
        const head = queue[0];
        if (head === undefined) return;
        if (r === CHILD && !shared && !w.held.includes(g)) return;
        const d = draft(w);
        d.chan[i]?.[r].shift();
        add(
          G_DELIVER[r],
          () => `${name}: receive ${describe(head.inbound)} on link ${g}`,
          fire(
            w,
            r,
            { type: 'received', transport: g, inbound: head.inbound },
            { ...NO_CTX, msgUid: head.uid, link: g },
            d
          )
        );
      });
      // Dispose
      if (st !== 'closed') {
        add(
          NONE,
          () => `${name}: dispose`,
          fire(w, r, { type: 'dispose' }, NO_CTX)
        );
      }
      // TransportClosed
      const g = link(state);
      if (!shared && st === 'connected' && !w.open.includes(g)) {
        add(
          beats(bounds, roleName(r)) ? G_HEARTBEAT[r] : NONE,
          () => `${name}: transport ${g} reports closed`,
          fire(w, r, { type: 'transportClosed', transport: g }, NO_CTX)
        );
      }
      // Timers: fire whenever armed.
      for (const key of w.timers[r]) {
        const timer = parseTimerKey(key);
        if (timer === undefined) continue;
        let group = NONE;
        switch (timer.kind) {
          case 'call':
            group = G_CALL_TIMEOUT[r];
            break;
          case 'handshake':
            group = r === CHILD ? G_CHILD_HS_TIMEOUT : G_PARENT_HS_TIMEOUT;
            break;
          case 'connectRetry':
            if (w.sends >= bounds.maxSends) continue;
            group = G_CONNECT_RETRY;
            break;
          case 'heartbeat':
            if (w.pings[r] >= pingBudget) continue;
            break;
          case 'heartbeatTimeout': {
            const peer = stateOf(w, other(r));
            const lost = !(
              (other(r) === PARENT || w.alive) &&
              status(peer) === 'connected' &&
              link(peer) === g
            );
            if (!lost && options.heartbeatTimeout === 'lost') continue;
            group = lost ? G_HEARTBEAT[r] : NONE;
            break;
          }
          default:
            break;
        }
        if (timer.kind === 'heartbeatTimeout') sameAsEndNoticed(w, r);
        const d = draft(w);
        d.timers[r] = d.timers[r].filter((k) => k !== key);
        if (timer.kind === 'connectRetry') d.sends += 1;
        add(
          group,
          () => `${name}: timer ${key} fires`,
          fire(w, r, { type: 'timer', timer }, NO_CTX, d)
        );
      }
    }
    // Handshake: RecvConnect / RecvConnectDuplicate, ConnectLost
    w.hs.forEach((queue, i) => {
      const head = queue[0];
      if (head === undefined) return;
      if (!w.frozen[PARENT]) {
        const d = draft(w);
        d.hs[i]?.shift();
        add(
          G_HANDSHAKE,
          () => `parent: receive ${describe(head)} from page ${i + 1}`,
          fire(
            w,
            PARENT,
            { type: 'handshakeReceived', inbound: head },
            NO_CTX,
            d
          )
        );
      }
      if (status(w.parent) === 'connecting' || w.frozen[PARENT]) {
        const lost = draft(w);
        lost.hs[i]?.shift();
        add(
          NONE,
          () =>
            `env: page ${i + 1}'s ${describe(head)} lost (parent not listening)`,
          { world: lost, issues: [] }
        );
      }
    });
    // LoseResult: a $/connect result is lost on its way to the child.
    const lostBack = w.hsBack[0];
    if (lostBack !== undefined && w.faults < bounds.maxFaults) {
      const d = draft(w);
      d.hsBack.shift();
      d.faults += 1;
      add(
        NONE,
        () =>
          `fault: ${describe(lostBack.inbound)} offering link ${lostBack.transport} lost`,
        { world: d, issues: [] }
      );
    }
    // Handshake: RecvConnectResult / Foreign / Ignored
    const back = w.hsBack[0];
    if (back !== undefined && w.alive && !w.frozen[CHILD]) {
      const d = draft(w);
      d.hsBack.shift();
      add(
        G_HANDSHAKE,
        () =>
          `child: receive ${describe(back.inbound)} offering link ${back.transport}`,
        fire(
          w,
          CHILD,
          {
            type: 'handshakeReceived',
            inbound: back.inbound,
            offered: back.transport
          },
          NO_CTX,
          d
        )
      );
    }
    // ChildReload: the old page's pagehide runs dispose; only what it posts
    // outlives the page. The new page starts at Init.
    if (w.alive && w.epoch < bounds.maxEpoch) {
      const [, effects] = w.frozen[CHILD]
        ? [w.child, []]
        : machine.child(w.child, { type: 'dispose' });
      const d = draft(w);
      for (const effect of effects) {
        if (effect.type === 'send') {
          post(d, effect.transport, PARENT, {
            inbound: toInbound(effect.message),
            uid: 0
          });
        }
      }
      if (!shared) d.chan = d.chan.map(([toParent]) => [toParent, []]);
      const [child, childEffects] = initialState(
        childOptions(bounds, w.epoch + 1)
      );
      d.epoch += 1;
      d.child = child;
      d.timers[CHILD] = timerKeys(childEffects);
      d.calls[CHILD] = Array.from({ length: slots[1] }, () => NO_CALL);
      d.handlers[CHILD] = [];
      d.sends = 0;
      d.open = [];
      d.hsBack = [];
      d.held = [];
      d.frozen[CHILD] = false;
      d.pings[CHILD] = 0;
      d.quit = false;
      add(NONE, () => `env: child page reloads (page ${w.epoch + 1})`, {
        world: d,
        issues: []
      });
    }
    // ChildGone: the page vanishes without a word. What the model keeps of
    // it (`issued`, `attempt`) stays in a closed copy of its state; the
    // handler counter, which the model has no variable for, is reset.
    if (w.alive) {
      const d = draft(w);
      d.alive = false;
      d.child =
        w.child.role === 'child'
          ? {
              ...w.child,
              nextHandler: 0,
              suspended: false,
              conn: { status: 'closed' }
            }
          : w.child;
      d.timers[CHILD] = [];
      d.calls[CHILD] = Array.from({ length: slots[1] }, () => NO_CALL);
      d.handlers[CHILD] = [];
      d.open = [];
      d.hsBack = [];
      d.held = [];
      d.frozen[CHILD] = false;
      d.chan = d.chan.map(([toParent]) => [toParent, []]);
      d.pings[CHILD] = 0;
      add(NONE, () => 'env: child page vanishes', { world: d, issues: [] });
    }
    // ParentReload: the old page's pagehide runs dispose (unless frozen: it
    // said goodbye when it froze); only what it posts outlives it. The new
    // page starts at Init and attaches to the same child window.
    if (w.pepoch < maxParentEpoch) {
      const [, effects] = w.frozen[PARENT]
        ? [w.parent, []]
        : machine.parent(w.parent, { type: 'dispose' });
      const d = draft(w);
      for (const effect of effects) {
        if (effect.type === 'send') {
          post(d, effect.transport, CHILD, {
            inbound: toInbound(effect.message),
            uid: 0
          });
        }
      }
      d.chan = d.chan.map(([, toChild]) => [[], toChild]);
      const [parent, parentEffects] = initialState(
        parentOptions(bounds, w.pepoch + 1)
      );
      d.pepoch += 1;
      // A new page's ports are new objects: transport numbers (the model's
      // `nextLink`) are never reused across pages.
      d.parent =
        parent.role === 'parent' && w.parent.role === 'parent'
          ? { ...parent, nextTransport: w.parent.nextTransport }
          : parent;
      d.timers[PARENT] = timerKeys(parentEffects);
      d.calls[PARENT] = Array.from({ length: slots[0] }, () => NO_CALL);
      d.handlers[PARENT] = [];
      d.open = [];
      d.hs = d.hs.map(() => []);
      d.frozen[PARENT] = false;
      d.loud[PARENT] = false;
      d.pings[PARENT] = 0;
      d.firstPage = 0;
      add(NONE, () => `env: parent page reloads (page ${w.pepoch + 1})`, {
        world: d,
        issues: []
      });
    }
    return out;
  }

  // --- invariants --------------------------------------------------------

  function invariantIssues(w: World): Issue[] {
    const issues: Issue[] = [];
    const parent = w.parent;
    if (parent.role === 'parent' && parent.nextTransport > maxLinks + 1) {
      issues.push(['TypeOK', 'more links than the bound']);
    }
    for (const r of ROLES) {
      const state = stateOf(w, r);
      const closed = status(state) === 'closed' || (r === CHILD && !w.alive);
      const g = r === CHILD && !w.alive ? 0 : link(state);
      for (const c of w.calls[r]) {
        if (c.n > 1 || (c.st === 'settled') !== (c.n === 1)) {
          issues.push(['SettleOnce', `uid ${c.uid} settled ${c.n} times`]);
        }
        if (c.how === 'ok' && c.resp !== c.uid) {
          issues.push([
            'NoStaleDelivery',
            `uid ${c.uid} settled with the answer to uid ${c.resp}`
          ]);
        }
        if (c.how === 'abort' && c.n !== 1) {
          issues.push([
            'CancelIsSafe',
            `aborted uid ${c.uid} settled ${c.n} times`
          ]);
        }
        if (c.st === 'pending' && c.sess !== g) {
          issues.push([
            'SessionIsolation',
            `pending uid ${c.uid} of link ${c.sess} while on ${g}`
          ]);
        }
      }
      for (const h of w.handlers[r]) {
        if (h.sess !== g) {
          issues.push([
            'SessionIsolation',
            `handler for uid ${h.uid} of link ${h.sess} while on ${g}`
          ]);
        }
      }
      if (closed) {
        const quiet =
          w.calls[r].every((c) => c.st !== 'pending') &&
          w.handlers[r].length === 0 &&
          g === 0 &&
          !w.loud[r] &&
          w.timers[r].length === 0 &&
          pendingCallCount(state) === 0;
        if (!quiet)
          issues.push(['ClosedIsQuiet', `${roleName(r)} closed but not quiet`]);
      }
    }
    const parentLink = link(w.parent);
    if (!w.open.every((g) => g === parentLink)) {
      issues.push([
        'SingleTransport',
        `open links [${w.open.join()}], parent on ${parentLink}`
      ]);
    }
    w.aborts.forEach((n, i) => {
      if (n > 1)
        issues.push([
          'CancelIsSafe',
          `handler for uid ${i + 1} aborted ${n} times`
        ]);
    });
    w.answers.forEach((n, i) => {
      if (n > 1)
        issues.push(['AnswerOnce', `uid ${i + 1} answered ${n} times`]);
    });
    w.runs.forEach((n, i) => {
      if (n > 1) issues.push(['RunOnce', `uid ${i + 1} ran ${n} times`]);
    });
    for (const r of ROLES) {
      if (!w.frozen[r]) continue;
      const state = stateOf(w, r);
      const quiet =
        status(state) !== 'connected' &&
        w.handlers[r].length === 0 &&
        w.calls[r].every((c) => c.st !== 'pending');
      if (!quiet) {
        issues.push(['SuspendIsQuiet', `${roleName(r)} frozen with a session`]);
      }
    }
    if (pin && parent.role === 'parent' && parent.accepted !== null) {
      if (pageOf(parent.accepted) !== w.firstPage) {
        issues.push([
          'PinnedToFirstPage',
          `serving page ${pageOf(parent.accepted)}, pinned ${w.firstPage}`
        ]);
      }
    }
    return issues;
  }

  /** `LostOnSession(ts)`: a message of a type in `types` lost on a current link, and the heartbeat not on both sides. */
  function lostOnSession(w: World, types: readonly string[]): boolean {
    if (bounds.heartbeat === true) return false;
    const links = [link(w.parent), w.alive ? link(w.child) : 0];
    return w.lostOn.some((note) => {
      const [g, t] = note.split(':');
      return links.includes(Number(g)) && types.includes(t ?? '');
    });
  }

  /** The disjunction under `HandshakeConverges`' `<>[]`. */
  function converged(w: World): boolean {
    const p = status(w.parent);
    const c = w.alive ? status(w.child) : 'closed';
    const anyLost = (): boolean => lostOnSession(w, MODEL_TYPES);
    return (
      (p === 'connected' &&
        c === 'connected' &&
        link(w.parent) === link(w.child)) ||
      lostOnSession(w, ['ready']) ||
      (p === 'closed' && (c !== 'connected' || anyLost())) ||
      (c === 'closed' && !w.quit && (p !== 'connected' || anyLost())) ||
      !w.alive ||
      w.frozen[PARENT] ||
      w.frozen[CHILD]
    );
  }

  /**
   * For `GiveUpReachesHandler`, per call uid: [`~Q`, `GaveUp`]. `~Q`: a
   * handler for the call runs unaborted, the child page is live, the
   * handler's page is not frozen and no `$/cancel` was lost on its session.
   * `GaveUp`: its caller settled it by timeout or abort.
   */
  function lingering(w: World): [number, number] {
    let gaveUp = 0;
    for (const c of [...w.calls[PARENT], ...w.calls[CHILD]]) {
      if (c.st === 'settled' && (c.how === 'timeout' || c.how === 'abort'))
        gaveUp |= 1 << (c.uid - 1);
    }
    if (!w.alive) return [0, gaveUp];
    let running = 0;
    for (const r of ROLES) {
      if (w.frozen[r]) continue;
      const state = stateOf(w, r);
      if (state.conn.status !== 'connected') continue;
      for (const h of state.conn.session.handlers) {
        if (h.aborted) continue;
        const ghost = w.handlers[r].find((x) => x.ref === h.ref);
        if (ghost === undefined || ghost.uid === 0) continue;
        if (w.lostOn.includes(`${ghost.sess}:cancel`)) continue;
        running |= 1 << (ghost.uid - 1);
      }
    }
    return [running, gaveUp];
  }

  // --- search ------------------------------------------------------------

  const ids = new Map<string, number>();
  const modelKeys = new Set<string>();
  const maskedKeys = new Set<string>();
  const parentOf: number[] = [];
  const labelOf: string[] = [];
  const depthOf: number[] = [];
  const unconverged: boolean[] = [];
  const pendingBits: number[] = [];
  /** Per world, bit `u - 1`: a handler for call `u` runs unaborted, both pages live and not frozen (`~Q`). */
  const lingerBits: number[] = [];
  /** Per world, bit `u - 1`: the caller gave up on call `u` (`GaveUp`). */
  const gaveUpBits: number[] = [];
  const graph = new Graph();
  const violations = new Map<Property, Violation>();
  let complete = true;

  const trace = (id: number, last?: string): string[] => {
    const steps: string[] = last === undefined ? [] : [last];
    for (let s = id; s > 0; s = parentOf[s] ?? 0) steps.push(labelOf[s] ?? '?');
    return steps.reverse();
  };
  const record = (issue: Issue, id: number, last?: string): void => {
    const [property, detail] = issue;
    if (!checked.has(property) || violations.has(property)) return;
    violations.set(property, { trace: trace(id, last), detail });
  };

  const init = initialWorld();
  const queue: (World | undefined)[] = [init];
  ids.set(fingerprint(init), 0);
  parentOf.push(-1);
  labelOf.push('init');
  depthOf.push(0);

  for (let id = 0; id < queue.length; id++) {
    const w = queue[id];
    if (w === undefined) break;
    queue[id] = undefined;
    options.observe?.(w);
    modelKeys.add(fingerprintText(modelKey(w)));
    maskedKeys.add(
      fingerprintText(
        JSON.stringify({
          ...w,
          parent: { ...w.parent, nextHandler: 0 },
          child: { ...w.child, nextHandler: 0 }
        })
      )
    );
    for (const issue of invariantIssues(w)) record(issue, id);
    unconverged[id] = !converged(w);
    let bits = 0;
    [...w.calls[0], ...w.calls[1]].forEach((c, k) => {
      if (c.st === 'pending') bits |= 1 << k;
    });
    pendingBits[id] = bits;
    [lingerBits[id], gaveUpBits[id]] = lingering(w);
    const stutterIssues: Issue[] = [];
    const succ = successors(w, stutterIssues);
    for (const issue of stutterIssues) record(issue, id);
    const out: [number, number][] = [];
    let enabled = 0;
    for (const s of succ) {
      const key = fingerprint(s.world);
      let target = ids.get(key);
      if (target === undefined) {
        target = queue.length;
        ids.set(key, target);
        queue.push(s.world);
        parentOf.push(id);
        labelOf.push(s.label());
        depthOf.push((depthOf[id] ?? 0) + 1);
      }
      for (const issue of s.issues) record(issue, id, s.label());
      if (target !== id && s.group >= 0) enabled |= 1 << s.group;
      out.push([target, s.group]);
    }
    graph.addState(out, enabled);
    if (options.stopOn !== undefined && violations.has(options.stopOn)) {
      complete = false;
      break;
    }
    if (options.stateLimit !== undefined && queue.length > options.stateLimit) {
      complete = false;
      break;
    }
  }

  if (complete) {
    const all = (): boolean => true;
    if (checked.has('HandshakeConverges')) {
      const s = graph.findFairCycle(
        GROUPS,
        all,
        (x) => unconverged[x] === true
      );
      if (s >= 0) {
        record(
          ['HandshakeConverges', 'a fair behaviour stays unconverged forever'],
          s,
          '(fair cycle or fair stuttering here)'
        );
      }
    }
    if (checked.has('GiveUpReachesHandler')) {
      for (let u = 1; u <= maxUid; u++) {
        const bit = (bits: number[], x: number): boolean =>
          (((bits[x] ?? 0) >> (u - 1)) & 1) === 1;
        const notQ = (x: number): boolean => bit(lingerBits, x);
        const after = graph.reachableWithin(
          (x) => bit(gaveUpBits, x) && notQ(x),
          notQ
        );
        const inside = (x: number): boolean => after[x] === 1;
        const s = graph.findFairCycle(GROUPS, inside, inside);
        if (s >= 0) {
          record(
            [
              'GiveUpReachesHandler',
              `the handler of call ${u} runs unaborted forever after its caller gave up`
            ],
            s,
            '(fair cycle or fair stuttering here)'
          );
          break;
        }
      }
    }
    if (checked.has('EventualSettle')) {
      const total = slots[0] + slots[1];
      for (let k = 0; k < total; k++) {
        const pending = (x: number): boolean =>
          (((pendingBits[x] ?? 0) >> k) & 1) === 1;
        const s = graph.findFairCycle(GROUPS, pending, pending);
        if (s >= 0) {
          record(
            [
              'EventualSettle',
              `call slot ${k} stays pending in a fair behaviour`
            ],
            s,
            '(fair cycle or fair stuttering here)'
          );
          break;
        }
      }
    }
  }

  return {
    states: graph.states,
    modelStates: modelKeys.size,
    statesWithoutHandlerCounter: maskedKeys.size,
    edges: graph.edges,
    depth: depthOf.reduce((a, b) => Math.max(a, b), 0),
    seconds: (performance.now() - started) / 1000,
    complete,
    violations
  };
}

// ---------------------------------------------------------------------------
// Refinement mapping

/**
 * The model state a world stands for: the value of every variable of
 * `Iwpc.tla`, computed from the two `PeerState`s and the environment.
 * Counting distinct images gives the number TLC reports.
 */
export function modelKey(w: World): string {
  const roles: readonly R[] = ROLES;
  const st = roles.map((r) =>
    r === CHILD && !w.alive ? 'closed' : status(stateOf(w, r))
  );
  const links = roles.map((r) =>
    r === CHILD && !w.alive ? 0 : link(stateOf(w, r))
  );
  const handlers = roles.map((r) => {
    const state = stateOf(w, r);
    if ((r === CHILD && !w.alive) || state.conn.status !== 'connected')
      return [];
    return state.conn.session.handlers
      .map((h) => {
        const ghost = w.handlers[r].find((x) => x.ref === h.ref);
        return JSON.stringify([
          h.id,
          ghost?.uid ?? 0,
          ghost?.sess ?? 0,
          h.aborted
        ]);
      })
      .sort();
  });
  const parent = w.parent;
  const child = w.child;
  const seen = roles.map((r) => {
    const state = stateOf(w, r);
    if ((r === CHILD && !w.alive) || state.conn.status !== 'connected')
      return [];
    return state.conn.session.seen.map(String).sort();
  });
  return JSON.stringify([
    w.epoch,
    w.alive,
    w.pepoch,
    w.frozen,
    w.freezes,
    seen,
    w.held,
    parent.role === 'parent' && parent.pinned !== null
      ? pageOf(parent.pinned)
      : 0,
    w.runs,
    w.firstPage,
    w.quit,
    st,
    links,
    w.calls.map((cs) =>
      cs.map((c) => [c.st, c.id, c.uid, c.sess, c.how, c.resp, c.n])
    ),
    [parent.nextSeq, child.nextSeq],
    handlers,
    child.role === 'child' ? child.attempt : 0,
    w.sends,
    parent.role === 'parent' ? parent.accepted : null,
    w.open,
    parent.role === 'parent' ? parent.nextTransport : 0,
    w.hs.map((q) => q.map(modelMsg)),
    w.hsBack.map((b) => [modelMsg(b.inbound), b.transport]),
    w.chan.map((qs) =>
      qs.map((q) => q.map((m) => [...modelMsg(m.inbound), m.uid]))
    ),
    w.nextUid,
    w.aborts,
    w.answers,
    w.loud,
    w.faults,
    w.lostOn
  ]);
}

/** The model's message types (`Msg(t, ...)`), for `lostOn`. */
const MODEL_TYPES: readonly string[] = [
  'req',
  'res',
  'cancel',
  'bye',
  'byeS',
  'ready'
];

/** The model's type of a session message. */
function modelType(inbound: Inbound): string {
  const [head, suspended] = modelMsg(inbound);
  switch (head) {
    case ReservedMethod.Bye:
      return suspended === undefined ? 'bye' : 'byeS';
    case ReservedMethod.Ready:
      return 'ready';
    default:
      return String(head);
  }
}

/** A message as the model sees it: `Msg(t, id, ...)`, `$/connect` ids, results. */
function modelMsg(inbound: Inbound): readonly unknown[] {
  if (!inbound.ok) return ['invalid'];
  const m = inbound.message;
  switch (m.kind) {
    case 'request':
      return m.method === ReservedMethod.Connect
        ? ['connect', m.id]
        : ['req', m.id];
    case 'success':
    case 'failure':
      return ['res', m.id];
    case 'notification':
      if (m.method === ReservedMethod.Cancel)
        return ['cancel', readId(m.params)];
      return m.method === ReservedMethod.Bye &&
        typeof m.params === 'object' &&
        m.params !== null &&
        'suspended' in m.params
        ? [m.method, 'suspended']
        : [m.method];
    default:
      return ['?'];
  }
}

function readId(params: unknown): unknown {
  return typeof params === 'object' && params !== null && 'id' in params
    ? params.id
    : undefined;
}

// ---------------------------------------------------------------------------
// Helpers

function timerKeys(effects: readonly PeerEffect[]): string[] {
  return effects
    .flatMap((e) => (e.type === 'armTimer' ? [timerKey(e.timer)] : []))
    .sort();
}

/**
 * `endNoticed` (a released Web Lock) is the model's `HeartbeatTimeout` too:
 * wherever the timer fires, the event must take the same step.
 */
function sameAsEndNoticed(
  w: { parent: PeerState; child: PeerState },
  r: R
): void {
  const state = stateOf(w, r);
  const transport = currentTransport(state);
  if (transport === null) return;
  const timer = step(state, {
    type: 'timer',
    timer: { kind: 'heartbeatTimeout' }
  });
  const noticed = step(state, { type: 'endNoticed', transport });
  if (JSON.stringify(timer) !== JSON.stringify(noticed)) {
    throw new Error(
      `endNoticed and the heartbeat timeout differ for the ${r === PARENT ? 'parent' : 'child'}`
    );
  }
}

function parseTimerKey(key: string): TimerId | undefined {
  if (key.startsWith('call:'))
    return { kind: 'call', ref: Number(key.slice(5)) };
  switch (key) {
    case 'handshake':
    case 'connectRetry':
    case 'heartbeat':
    case 'heartbeatTimeout':
      return { kind: key };
    default:
      return undefined;
  }
}

function howOf(outcome: CallOutcome): How {
  if (outcome.ok) return 'ok';
  switch (outcome.kind) {
    case 'timeout':
      return 'timeout';
    case 'aborted':
      return 'abort';
    case 'connectionLost':
      return 'lost';
    case 'disposed':
      return 'disposed';
    case 'transport':
      // `sendFailed` has `CallTimeout`'s shape; the explorer never feeds it.
      return 'timeout';
    default:
      // A response that carries an error settles the call like any response.
      return 'ok';
  }
}

function isPing(message: JsonRpcMessage): boolean {
  return (
    'method' in message &&
    message.method === ReservedMethod.Ping &&
    'id' in message
  );
}

/** What the model's `DuplicateMessage` may repeat: a call's request, a response, `$/cancel`. */
function isDuplicable(msg: Msg): boolean {
  const inbound = msg.inbound;
  if (!inbound.ok) return false;
  const m = inbound.message;
  return (
    (m.kind === 'request' && msg.uid > 0) ||
    m.kind === 'success' ||
    m.kind === 'failure' ||
    (m.kind === 'notification' && m.method === ReservedMethod.Cancel)
  );
}

/** The child page of a `$/connect` id or epoch: `"c2:1"` or `"c2"` -> 2. */
function pageOf(id: unknown): number {
  const match = /^c(\d+)/.exec(String(id));
  return match === null ? -1 : Number(match[1]);
}

function describe(inbound: Inbound): string {
  if (!inbound.ok) return 'invalid message';
  const m = inbound.message;
  switch (m.kind) {
    case 'request':
      return `${m.method} request ${m.id}`;
    case 'notification':
      return m.method;
    case 'success':
      return `result for ${m.id}`;
    case 'failure':
      return `error ${m.error.code} for ${String(m.id)}`;
    default:
      return 'message';
  }
}

/**
 * 64-bit fingerprint of a world, as TLC identifies states. Every object in
 * a world is built with one fixed key order, so `JSON.stringify` is
 * canonical. Collision probability for n states is about n² / 2^65.
 */
function fingerprint(w: World): string {
  return fingerprintText(JSON.stringify(w));
}

function fingerprintText(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 =
    Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^
    Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 =
    Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^
    Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h1 >>> 0).toString(36)}.${(h2 >>> 0).toString(36)}`;
}
