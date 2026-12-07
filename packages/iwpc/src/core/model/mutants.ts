/**
 * Deliberately broken variants of `step`, one per property, mirroring the
 * spec's `Mutant...` switches (`packages/iwpc/spec/mutants/`). Each wraps the
 * production `step`: it rewrites the event it sees or the state/effects it
 * returns. Nothing here is reachable from the library's API.
 */
import { ErrorCode, ReservedMethod, failure } from '../../wire';
import { armedTimers, timerKey } from '../selectors';
import { connectId, step } from '../step';
import type { PeerEffect, PeerEvent, PeerState, StepResult } from '../types';
import type {
  Bounds,
  ExploreOptions,
  Machine,
  Property,
  Step
} from './explorer';

export type Mutant = {
  /** The spec's switch(es). */
  readonly name: string;
  readonly property: Property;
  readonly machine: Machine;
  readonly sharedChannel?: boolean;
  /** Smallest bounds at which the bug shows, for the fast suite. */
  readonly smallBounds: Bounds;
  /** The spec's mutant config bounds, when not `IwpcCalls.cfg`'s. */
  readonly bounds?: Bounds;
};

const both = (s: Step): Machine => ({ parent: s, child: s });
const childOnly = (s: Step): Machine => ({ parent: step, child: s });
const parentOnly = (s: Step): Machine => ({ parent: s, child: step });

const filterEffects =
  (
    when: (event: PeerEvent, pre: PeerState) => boolean,
    drop: (e: PeerEffect) => boolean
  ): Step =>
  (pre, event) => {
    const [next, effects] = step(pre, event);
    return when(event, pre)
      ? [next, effects.filter((e) => !drop(e))]
      : [next, effects];
  };

/** MutantNoPendingGuard: a timed-out call stays matchable, so its late response settles it again. */
const noPendingGuard: Step = (pre, event) => {
  const [next, effects] = step(pre, event);
  if (
    event.type !== 'timer' ||
    event.timer.kind !== 'call' ||
    pre.conn.status !== 'connected' ||
    next.conn.status !== 'connected'
  ) {
    return [next, effects];
  }
  const ref = event.timer.ref;
  const call = pre.conn.session.pending.find((c) => c.ref === ref);
  if (call === undefined) return [next, effects];
  const session = next.conn.session;
  return [
    {
      ...next,
      conn: {
        status: 'connected',
        session: { ...session, pending: [...session.pending, call] }
      }
    },
    effects
  ];
};

/** MutantSharedChannel (code side): a session message is acted on whatever transport it came from. */
const anyTransport =
  (inner: Step): Step =>
  (pre, event) => {
    if (event.type === 'received' && pre.conn.status === 'connected') {
      return inner(pre, { ...event, transport: pre.conn.session.transport });
    }
    return inner(pre, event);
  };

/** MutantNoEpochInIds: responses are matched on the counter only, not the page epoch. */
const noEpochInIds =
  (inner: Step): Step =>
  (pre, event) => {
    if (event.type === 'received' && event.inbound.ok) {
      const m = event.inbound.message;
      if (
        (m.kind === 'success' || m.kind === 'failure') &&
        typeof m.id === 'string'
      ) {
        const counter = m.id.slice(m.id.lastIndexOf(':') + 1);
        return inner(pre, {
          ...event,
          inbound: {
            ok: true,
            message: { ...m, id: `${pre.epoch}:${counter}` }
          }
        });
      }
    }
    return inner(pre, event);
  };

/** MutantNoHeal: a connected child ignores a `$/connect` result that is not its own. */
const noHeal: Step = (pre, event) => {
  if (
    pre.role === 'child' &&
    pre.conn.status === 'connected' &&
    event.type === 'handshakeReceived' &&
    event.inbound.ok &&
    event.inbound.message.kind === 'success' &&
    event.inbound.message.id !== connectId(pre)
  ) {
    return [pre, []];
  }
  return step(pre, event);
};

function cancelTarget(event: PeerEvent): unknown {
  if (event.type !== 'received' || !event.inbound.ok) return undefined;
  const m = event.inbound.message;
  if (m.kind !== 'notification' || m.method !== ReservedMethod.Cancel)
    return undefined;
  const params: unknown = m.params;
  return typeof params === 'object' && params !== null && 'id' in params
    ? params.id
    : undefined;
}

/** MutantAbortTwice: a handler's signal is aborted without checking it already was. */
const abortTwice: Step = (pre, event) => {
  const [next, effects] = step(pre, event);
  if (pre.conn.status !== 'connected') return [next, effects];
  const target = cancelTarget(event);
  const still = new Set(
    next.conn.status === 'connected'
      ? next.conn.session.handlers.map((h) => h.ref)
      : []
  );
  const extra: PeerEffect[] = [];
  for (const h of pre.conn.session.handlers) {
    if (!h.aborted) continue;
    const settledNow =
      event.type === 'handlerSettled' && event.handler === h.ref;
    if (
      (target !== undefined && target === h.id) ||
      (!still.has(h.ref) && !settledNow)
    ) {
      extra.push({ type: 'abortHandler', handler: h.ref });
    }
  }
  return [next, [...effects, ...extra]];
};

/** MutantCancelReplies: `$/cancel` is answered with -32001 at once, and again when the handler settles. */
const cancelReplies: Step = (pre, event): StepResult => {
  const [next, effects] = step(pre, event);
  if (pre.conn.status !== 'connected') return [next, effects];
  const transport = pre.conn.session.transport;
  const handlers = pre.conn.session.handlers;
  const extra: PeerEffect[] = effects.flatMap((e): PeerEffect[] => {
    if (e.type !== 'abortHandler' || cancelTarget(event) === undefined)
      return [];
    const h = handlers.find((x) => x.ref === e.handler);
    return h === undefined
      ? []
      : [
          {
            type: 'send',
            transport,
            message: failure(h.id, ErrorCode.Cancelled, 'Request cancelled')
          }
        ];
  });
  return [next, [...effects, ...extra]];
};

/**
 * MutantNoRequestMemory: the callee drops a repeated request id only while
 * its handler runs (the code before R12), so a duplicate that arrives after
 * the answer runs again.
 */
const noRequestMemory: Step = (pre, event) => {
  if (pre.conn.status !== 'connected') return step(pre, event);
  const session = pre.conn.session;
  const running = session.handlers.map((h) => h.id);
  const forgetful: PeerState = {
    ...pre,
    conn: { status: 'connected', session: { ...session, seen: running } }
  };
  return step(forgetful, event);
};

/** MutantFreezeKeepsSession: pagehide/pageshow with `persisted` do nothing. */
const freezeKeepsSession: Step = (pre, event) =>
  event.type === 'suspend' || event.type === 'resume'
    ? [pre, []]
    : step(pre, event);

/** MutantNoPin: a pinned parent accepts `$/connect` from any child page. */
const noPin: Step = (pre, event) => {
  if (
    pre.role !== 'parent' ||
    event.type !== 'handshakeReceived' ||
    pre.pinned === null
  ) {
    return step(pre, event);
  }
  const [next, effects] = step({ ...pre, pinned: null }, event);
  return [
    next.role === 'parent' ? { ...next, pinned: pre.pinned } : next,
    effects
  ];
};

/**
 * MutantReconnectGivesUp: a reconnecting child closes when its handshake
 * timer fires (the code before R19), however many attempts are left.
 */
const reconnectGivesUp: Step = (pre, event) => {
  if (
    pre.role === 'child' &&
    pre.conn.status === 'reconnecting' &&
    !pre.suspended &&
    event.type === 'timer' &&
    event.timer.kind === 'handshake'
  ) {
    return [
      { ...pre, suspended: false, conn: { status: 'closed' } },
      [
        { type: 'clearTimer', timer: { kind: 'connectRetry' } },
        { type: 'stateChanged', status: 'closed', reason: 'handshakeTimeout' }
      ]
    ];
  }
  return step(pre, event);
};

/**
 * MutantNoReady: the parent is connected as soon as it accepts a
 * `$/connect` (the code before R20); the child sends no `$/ready`, and the
 * parent sends no `$/bye` on the transport it leaves.
 */
const noReady: Step = (pre, event) => {
  const [next, effects] = step(pre, event);
  const isBye = (e: PeerEffect): boolean =>
    e.type === 'send' &&
    'method' in e.message &&
    (e.message.method === ReservedMethod.Ready ||
      e.message.method === ReservedMethod.Bye);
  if (pre.role === 'child') {
    return event.type === 'handshakeReceived'
      ? [next, effects.filter((e) => !isBye(e))]
      : [next, effects];
  }
  const conn = next.conn;
  if (
    event.type !== 'handshakeReceived' ||
    next.role !== 'parent' ||
    (conn.status !== 'connecting' && conn.status !== 'reconnecting') ||
    conn.offered === undefined ||
    next.nextTransport === (pre.role === 'parent' ? pre.nextTransport : 0)
  ) {
    return [next, effects];
  }
  const connected: PeerState = {
    ...next,
    conn: {
      status: 'connected',
      session: {
        transport: conn.offered,
        pending: [],
        handlers: [],
        ping: null,
        seen: []
      }
    }
  };
  const before = armedTimers(pre).map(timerKey);
  const after = armedTimers(connected);
  const timers: PeerEffect[] = [
    ...armedTimers(pre)
      .filter((t) => !after.map(timerKey).includes(timerKey(t)))
      .map((timer): PeerEffect => ({ type: 'clearTimer', timer })),
    ...after
      .filter((t) => !before.includes(timerKey(t)))
      .map((timer): PeerEffect => ({ type: 'armTimer', timer, ms: 100 }))
  ];
  return [
    connected,
    [
      ...effects.filter((e) => !isBye(e) && e.type !== 'stateChanged'),
      ...timers,
      ...(pre.conn.status === 'connected'
        ? []
        : [{ type: 'stateChanged', status: 'connected' } as PeerEffect])
    ]
  ];
};

/** `mutants/HeartbeatConverges.cfg` and `ReconnectConverges.cfg`: one page, no calls. */
const RECONNECT: Bounds = {
  maxEpoch: 1,
  maxAttempts: 2,
  maxSends: 1,
  parentCalls: 0,
  childCalls: 0,
  maxFaults: 0,
  heartbeat: false
};

const CALLS: Bounds = {
  maxEpoch: 2,
  maxAttempts: 1,
  maxSends: 1,
  parentCalls: 1,
  childCalls: 1,
  maxFaults: 0,
  heartbeat: false
};

/**
 * `mutants/IdSpaces.cfg`: one child page making two calls. Code request ids
 * count from 0 and attempts from 1, so the second call meets the first
 * `$/connect` (the spec counts calls from 1 and needs one).
 */
const SHARED_ID_SPACE: Bounds = {
  maxEpoch: 1,
  maxAttempts: 1,
  maxSends: 1,
  parentCalls: 0,
  childCalls: 2,
  maxFaults: 0,
  heartbeat: false
};

/** MutantSharedIdSpace: `$/connect` ids are `"<epoch>:<attempt>"`, the shape of request ids (#38). */
const sharedIdSpace: Step = (pre, event) => {
  // Its results come back with the old id: map it to the one `step` expects.
  if (
    pre.role === 'child' &&
    event.type === 'handshakeReceived' &&
    event.inbound.ok &&
    event.inbound.message.kind === 'success' &&
    event.inbound.message.id === `${pre.epoch}:${pre.attempt}`
  ) {
    event = {
      ...event,
      inbound: {
        ...event.inbound,
        message: { ...event.inbound.message, id: connectId(pre) }
      }
    };
  }
  const [next, effects] = step(pre, event);
  return [
    next,
    effects.map((e) =>
      e.type === 'sendHandshake' &&
      'method' in e.message &&
      'id' in e.message &&
      pre.role === 'child'
        ? {
            ...e,
            message: { ...e.message, id: `${pre.epoch}:${pre.attempt}` }
          }
        : e
    )
  ];
};

/** The spec's mutants, in its order. Full-size runs use `IwpcCalls.cfg`'s bounds, as the spec does. */
export const MUTANTS: readonly Mutant[] = [
  {
    name: 'MutantNoPendingGuard',
    property: 'SettleOnce',
    machine: both(noPendingGuard),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0 }
  },
  {
    name: 'MutantSharedChannel + MutantNoEpochInIds',
    property: 'NoStaleDelivery',
    machine: {
      parent: anyTransport(step),
      child: anyTransport(noEpochInIds(step))
    },
    sharedChannel: true,
    smallBounds: { ...CALLS, parentCalls: 0 }
  },
  {
    name: 'MutantNoTimeout',
    property: 'EventualSettle',
    machine: both(
      filterEffects(
        () => true,
        (e) => e.type === 'armTimer' && e.timer.kind === 'call'
      )
    ),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0 }
  },
  {
    name: 'MutantDisposeKeepsWork',
    property: 'ClosedIsQuiet',
    machine: both(
      filterEffects(
        (event) => event.type === 'dispose',
        (e) =>
          e.type === 'settle' ||
          e.type === 'abortHandler' ||
          (e.type === 'clearTimer' && e.timer.kind === 'call')
      )
    ),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0 }
  },
  {
    name: 'MutantSharedChannel',
    property: 'SessionIsolation',
    machine: both(anyTransport(step)),
    sharedChannel: true,
    smallBounds: { ...CALLS, childCalls: 0 }
  },
  {
    name: 'MutantKeepOldLink',
    property: 'SingleTransport',
    machine: parentOnly(
      filterEffects(
        (event) => event.type === 'handshakeReceived',
        (e) => e.type === 'closeTransport'
      )
    ),
    smallBounds: { ...CALLS, parentCalls: 0, childCalls: 0 }
  },
  {
    name: 'MutantNoHeal',
    property: 'HandshakeConverges',
    machine: childOnly(noHeal),
    // Healing (R7) backs up the suspended `$/bye` on the left transport
    // (R20): it shows only when that `$/bye` is lost.
    smallBounds: { ...CALLS, parentCalls: 0, childCalls: 0, maxFaults: 1 },
    bounds: { ...CALLS, parentCalls: 0, childCalls: 0, maxFaults: 1 }
  },
  {
    name: 'MutantAbortTwice',
    property: 'CancelIsSafe',
    machine: both(abortTwice),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0 }
  },
  {
    name: 'MutantCancelReplies',
    property: 'AnswerOnce',
    machine: both(cancelReplies),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0 }
  },
  {
    name: 'MutantNoRequestMemory',
    property: 'RunOnce',
    machine: both(noRequestMemory),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0, maxFaults: 1 },
    bounds: { ...CALLS, maxFaults: 1 }
  },
  {
    name: 'MutantFreezeKeepsSession',
    property: 'SuspendIsQuiet',
    machine: both(freezeKeepsSession),
    smallBounds: { ...CALLS, maxEpoch: 1, childCalls: 0, maxFreezes: 1 },
    bounds: { ...CALLS, maxEpoch: 1, maxFreezes: 1 }
  },
  {
    name: 'MutantFreezeKeepsSession (no heartbeat)',
    property: 'HandshakeConverges',
    machine: both(freezeKeepsSession),
    smallBounds: {
      ...CALLS,
      maxEpoch: 1,
      parentCalls: 0,
      childCalls: 0,
      maxFreezes: 1
    },
    bounds: {
      ...CALLS,
      maxEpoch: 1,
      parentCalls: 0,
      childCalls: 0,
      maxFreezes: 1
    }
  },
  {
    name: 'MutantNoPin',
    property: 'PinnedToFirstPage',
    machine: parentOnly(noPin),
    smallBounds: { ...CALLS, parentCalls: 0, childCalls: 0, pin: true },
    bounds: { ...CALLS, parentCalls: 0, childCalls: 0, pin: true }
  },
  {
    name: 'MutantSharedIdSpace',
    property: 'IdSpaces',
    machine: childOnly(sharedIdSpace),
    smallBounds: SHARED_ID_SPACE,
    bounds: SHARED_ID_SPACE
  },
  {
    name: 'MutantTimeoutNoCancel',
    property: 'GiveUpReachesHandler',
    machine: both(
      filterEffects(
        (event) => event.type === 'timer' && event.timer.kind === 'call',
        (e) =>
          e.type === 'send' &&
          'method' in e.message &&
          e.message.method === ReservedMethod.Cancel
      )
    ),
    smallBounds: { ...CALLS, maxEpoch: 1 },
    bounds: { ...CALLS, maxEpoch: 1 }
  },
  {
    name: 'MutantSilentHeartbeat',
    property: 'HandshakeConverges',
    machine: both(
      filterEffects(
        (event) =>
          event.type === 'timer' && event.timer.kind === 'heartbeatTimeout',
        (e) =>
          e.type === 'send' &&
          'method' in e.message &&
          e.message.method === ReservedMethod.Bye
      )
    ),
    smallBounds: { ...RECONNECT, heartbeat: 'parent' },
    bounds: { ...RECONNECT, heartbeat: 'parent' }
  },
  {
    name: 'MutantNoReady',
    property: 'HandshakeConverges',
    machine: both(noReady),
    smallBounds: { ...RECONNECT, maxSends: 1, parentCalls: 0 },
    bounds: {
      maxEpoch: 2,
      maxAttempts: 2,
      maxSends: 2,
      parentCalls: 1,
      childCalls: 0,
      maxFaults: 0,
      heartbeat: false
    }
  },
  {
    name: 'MutantReconnectGivesUp',
    property: 'HandshakeConverges',
    machine: childOnly(reconnectGivesUp),
    smallBounds: { ...RECONNECT, heartbeat: 'child' },
    bounds: { ...RECONNECT, heartbeat: 'child' }
  }
];

/** Explorer options for a mutant: only its property is checked, as in the spec's mutant configs. */
export function mutantRun(mutant: Mutant, bounds: Bounds): ExploreOptions {
  const liveness =
    mutant.property === 'EventualSettle' ||
    mutant.property === 'GiveUpReachesHandler' ||
    mutant.property === 'HandshakeConverges';
  return {
    bounds,
    machine: mutant.machine,
    sharedChannel: mutant.sharedChannel ?? false,
    check: [mutant.property],
    ...(liveness ? {} : { stopOn: mutant.property })
  };
}
