// @vitest-environment node
/**
 * Example tests for what the model leaves abstract (the refinements listed
 * in `src/core/README.md`). The protocol itself is checked exhaustively in
 * `model/conformance.test.ts`.
 */
import { describe, expect, test } from 'vitest';

import {
  ErrorCode,
  failure,
  notification,
  parseMessage,
  request,
  success
} from '../wire';
import type { JsonRpcMessage } from '../wire';
import {
  armedTimers,
  connectId,
  errorKindForCode,
  initialState,
  pendingCallCount,
  status,
  step
} from './index';
import type {
  ChildState,
  Inbound,
  ParentState,
  PeerEffect,
  PeerEvent,
  PeerState
} from './index';

const HB = { interval: 100, timeout: 300 };

function inbound(message: JsonRpcMessage): Inbound {
  const parsed = parseMessage(message);
  if (!parsed.ok) throw new Error(parsed.error.message);
  return { ok: true, message: parsed.message };
}

function run(
  state: PeerState,
  ...events: PeerEvent[]
): [PeerState, PeerEffect[]] {
  let current = state;
  let all: PeerEffect[] = [];
  for (const event of events) {
    const [next, effects] = step(current, event);
    current = next;
    all = [...all, ...effects];
  }
  return [current, all];
}

function parent(heartbeat?: typeof HB): ParentState {
  const [state] = initialState({
    role: 'parent',
    epoch: 'P',
    handshakeTimeout: 5000,
    heartbeat
  });
  if (state.role !== 'parent') throw new Error('role');
  return state;
}

function child(
  options: { heartbeat?: typeof HB; maxAttempts?: number } = {}
): ChildState {
  const [state] = initialState({
    role: 'child',
    epoch: 'C',
    handshakeTimeout: 5000,
    connectRetryInterval: 50,
    ...options
  });
  if (state.role !== 'child') throw new Error('role');
  return state;
}

const connect = (id: string, epoch = 'C'): PeerEvent => ({
  type: 'handshakeReceived',
  inbound: inbound(request(id, '$/connect', { protocol: 1, epoch }))
});

const recv = (transport: number, message: JsonRpcMessage): PeerEvent => ({
  type: 'received',
  transport,
  inbound: inbound(message)
});

/** A parent connected on transport 1 to child page `C`, attempt 1. */
function connectedParent(heartbeat?: typeof HB): PeerState {
  return run(
    parent(heartbeat),
    connect('C:c1'),
    recv(1, notification('$/ready'))
  )[0];
}

/** A child connected on transport 7. */
function connectedChild(
  options: { heartbeat?: typeof HB; maxAttempts?: number } = {}
): PeerState {
  return run(child(options), {
    type: 'handshakeReceived',
    inbound: inbound(success('C:c1', { protocol: 1, epoch: 'P' })),
    offered: 7
  })[0];
}

describe('initial state and handshake', () => {
  test('the parent arms its handshake timeout (R4)', () => {
    const [state, effects] = initialState({
      role: 'parent',
      epoch: 'P',
      handshakeTimeout: 5000
    });
    expect(status(state)).toBe('connecting');
    expect(effects).toEqual([
      { type: 'armTimer', timer: { kind: 'handshake' }, ms: 5000 }
    ]);
  });

  test('the child arms its handshake timeout and posts its first $/connect at once', () => {
    const [state, effects] = initialState({
      role: 'child',
      epoch: 'C',
      handshakeTimeout: 5000,
      connectRetryInterval: 50
    });
    expect(effects).toEqual([
      { type: 'armTimer', timer: { kind: 'handshake' }, ms: 5000 },
      { type: 'armTimer', timer: { kind: 'connectRetry' }, ms: 0 }
    ]);
    const [, posted] = step(state, {
      type: 'timer',
      timer: { kind: 'connectRetry' }
    });
    expect(posted).toEqual([
      {
        type: 'sendHandshake',
        message: request('C:c1', '$/connect', { protocol: 1, epoch: 'C' })
      },
      { type: 'armTimer', timer: { kind: 'connectRetry' }, ms: 50 }
    ]);
  });

  test('reposts of one attempt back off: twice the wait each time, at most 1 s; a new attempt starts over (#82, finding 9)', () => {
    const retry: PeerEvent = { type: 'timer', timer: { kind: 'connectRetry' } };
    const waits = (from: PeerState, posts: number): number[] => {
      const out: number[] = [];
      let state = from;
      for (let i = 0; i < posts; i++) {
        const [next, effects] = step(state, retry);
        state = next;
        for (const e of effects)
          if (e.type === 'armTimer' && e.timer.kind === 'connectRetry')
            out.push(e.ms);
      }
      return out;
    };
    expect(waits(child(), 8)).toEqual([
      50, 100, 200, 400, 800, 1000, 1000, 1000
    ]);
    // The handshake timeout of a reconnecting child starts a new attempt.
    let lost = connectedChild();
    [lost] = run(lost, { type: 'transportClosed', transport: 7 });
    expect(status(lost)).toBe('reconnecting');
    let posted: PeerState = lost;
    for (let i = 0; i < 5; i++) [posted] = step(posted, retry);
    const [next] = step(posted, {
      type: 'timer',
      timer: { kind: 'handshake' }
    });
    expect((next as ChildState).sends).toBe(0);
    expect(waits(next, 2)).toEqual([50, 100]);
  });

  test('the parent opens a new transport per accepted $/connect and replies on it (R1)', () => {
    const [offered, effects] = run(parent(HB), connect('C:c1'));
    // Not connected yet: the handshake timer runs on until $/ready (R20).
    expect(status(offered)).toBe('connecting');
    expect(effects).toEqual([
      { type: 'openTransport', transport: 1, connectId: 'C:c1' },
      {
        type: 'sendHandshake',
        message: success('C:c1', { protocol: 1, epoch: 'P' }),
        transport: 1
      }
    ]);
    const [state, ready] = step(offered, recv(1, notification('$/ready')));
    expect(ready).toEqual([
      { type: 'clearTimer', timer: { kind: 'handshake' } },
      { type: 'armTimer', timer: { kind: 'heartbeat' }, ms: 100 },
      { type: 'armTimer', timer: { kind: 'heartbeatTimeout' }, ms: 300 },
      { type: 'stateChanged', status: 'connected' }
    ]);
    expect(armedTimers(state)).toEqual([
      { kind: 'heartbeat' },
      { kind: 'heartbeatTimeout' }
    ]);
  });

  test('the child confirms the offered transport with $/ready (R20)', () => {
    const [, effects] = run(child(), {
      type: 'handshakeReceived',
      inbound: inbound(success('C:c1', { protocol: 1, epoch: 'P' })),
      offered: 7
    });
    const kinds = effects.map((e) => e.type);
    expect(effects).toContainEqual({
      type: 'send',
      transport: 7,
      message: notification('$/ready')
    });
    expect(kinds.indexOf('openTransport')).toBeLessThan(kinds.indexOf('send'));
  });

  test('#82 finding 2: a child that gave up leaves no parent connected (R20)', () => {
    // The child's last $/connect arrives after its handshake timer closed
    // it; the closed child ignores the result and sends no $/ready.
    const [offered] = run(parent(), connect('C:c1'));
    expect(status(offered)).toBe('connecting');
    // A message other than $/ready on the offered transport changes nothing.
    expect(step(offered, recv(1, request('C:1', 'work')))).toEqual([
      offered,
      []
    ]);
    const [state, effects] = step(offered, {
      type: 'timer',
      timer: { kind: 'handshake' }
    });
    expect(status(state)).toBe('closed');
    expect(effects).toEqual([
      { type: 'send', transport: 1, message: notification('$/bye') },
      { type: 'closeTransport', transport: 1 },
      { type: 'stateChanged', status: 'closed', reason: 'handshakeTimeout' }
    ]);
  });

  test('#82 finding 4: a lost result and ignored retries leave no parent connected (R3, R20)', () => {
    // The result never reaches the child, which retries the same id.
    const [offered] = run(parent(), connect('C:c1'));
    const [retried, none] = step(offered, connect('C:c1'));
    expect([retried, none]).toEqual([offered, []]);
    const [state] = step(retried, {
      type: 'timer',
      timer: { kind: 'handshake' }
    });
    expect(status(state)).toBe('closed');
  });

  test('a reconnecting parent waits on its offer; a newer $/connect replaces it (R8, R20)', () => {
    const [offered, effects] = run(connectedParent(), connect('D:c1', 'D'));
    expect(status(offered)).toBe('reconnecting');
    expect(effects).toContainEqual({
      type: 'stateChanged',
      status: 'reconnecting'
    });
    expect(effects[0]).toEqual({
      type: 'send',
      transport: 1,
      message: notification('$/bye', { suspended: true })
    });
    const [next, again] = step(offered, connect('D:c2', 'D'));
    expect(again.slice(0, 2)).toEqual([
      {
        type: 'send',
        transport: 2,
        message: notification('$/bye', { suspended: true })
      },
      { type: 'closeTransport', transport: 2 }
    ]);
    // A late $/ready on the replaced transport is stale.
    expect(step(next, recv(2, notification('$/ready')))).toEqual([next, []]);
    expect(status(step(next, recv(3, notification('$/ready')))[0])).toBe(
      'connected'
    );
  });

  test('dispose and suspend give up an offered transport with $/bye (R13, R20)', () => {
    const [offered] = run(parent(), connect('C:c1'));
    expect(step(offered, { type: 'dispose' })[1].slice(0, 2)).toEqual([
      { type: 'send', transport: 1, message: notification('$/bye') },
      { type: 'closeTransport', transport: 1 }
    ]);
    const [frozen, effects] = step(offered, { type: 'suspend' });
    expect(status(frozen)).toBe('connecting');
    expect(effects).toEqual([
      {
        type: 'send',
        transport: 1,
        message: notification('$/bye', { suspended: true })
      },
      { type: 'closeTransport', transport: 1 }
    ]);
    expect(step(frozen, recv(1, notification('$/ready')))).toEqual([
      frozen,
      []
    ]);
  });

  test('a new $/connect closes the previous transport before opening the next (R8)', () => {
    const [, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1000 },
      connect('D:1', 'D')
    );
    const kinds = effects.map((e) => e.type);
    expect(kinds.indexOf('closeTransport')).toBeLessThan(
      kinds.indexOf('openTransport')
    );
    expect(effects).toContainEqual({
      type: 'settle',
      ref: 1,
      outcome: { ok: false, kind: 'connectionLost' }
    });
  });

  test('a retry of the accepted $/connect is ignored (R3)', () => {
    const state = connectedParent();
    expect(step(state, connect('C:c1'))).toEqual([state, []]);
  });

  test('$/connect with wrong params, or anything else on the handshake path, is a protocol error', () => {
    const state = parent();
    const bad = step(state, {
      type: 'handshakeReceived',
      inbound: inbound(
        request('C:c1', '$/connect', { protocol: 2, epoch: 'C' })
      )
    });
    expect(bad).toEqual([
      state,
      [
        expect.objectContaining({
          type: 'protocolError',
          reason: 'invalidConnect'
        })
      ]
    ]);
    const other = step(state, {
      type: 'handshakeReceived',
      inbound: inbound(notification('x'))
    });
    expect(other[1]).toEqual([
      expect.objectContaining({
        type: 'protocolError',
        reason: 'unexpectedMessage'
      })
    ]);
  });

  test('the child takes a result for its attempt only with a transport', () => {
    const state = child();
    const result = inbound(success('C:c1', { protocol: 1, epoch: 'P' }));
    expect(
      step(state, { type: 'handshakeReceived', inbound: result })[1]
    ).toEqual([
      expect.objectContaining({
        type: 'protocolError',
        reason: 'invalidConnectResult'
      })
    ]);
    const [next, effects] = step(state, {
      type: 'handshakeReceived',
      inbound: result,
      offered: 3
    });
    expect(status(next)).toBe('connected');
    expect(effects).toContainEqual({
      type: 'openTransport',
      transport: 3,
      connectId: 'C:c1'
    });
  });

  test('a result for another attempt while connected starts a new attempt (R7)', () => {
    const [state, effects] = step(connectedChild(), {
      type: 'handshakeReceived',
      inbound: inbound(success('C:c9', { protocol: 1, epoch: 'P' })),
      offered: 8
    });
    expect(status(state)).toBe('reconnecting');
    if (state.role !== 'child') throw new Error('role');
    expect(connectId(state)).toBe('C:c2');
    expect(effects).toContainEqual({ type: 'closeTransport', transport: 7 });
    expect(effects).not.toContainEqual(
      expect.objectContaining({ type: 'openTransport' })
    );
  });

  test('a child with no attempt left closes when its session is lost', () => {
    const [state, effects] = step(connectedChild({ maxAttempts: 1 }), {
      type: 'transportClosed',
      transport: 7
    });
    expect(status(state)).toBe('closed');
    expect(effects).toContainEqual({
      type: 'stateChanged',
      status: 'closed',
      reason: 'attemptsExhausted'
    });
    expect(armedTimers(state)).toEqual([]);
  });

  test('a reconnecting child starts a new attempt on its handshake timeout (R19)', () => {
    const lost = run(connectedChild({ maxAttempts: 3 }), {
      type: 'transportClosed',
      transport: 7
    })[0];
    expect(status(lost)).toBe('reconnecting');
    const timeout: PeerEvent = { type: 'timer', timer: { kind: 'handshake' } };
    const [again, effects] = step(lost, timeout);
    expect(status(again)).toBe('reconnecting');
    expect(again.role === 'child' && again.attempt).toBe(3);
    expect(effects).toEqual([
      { type: 'clearTimer', timer: { kind: 'connectRetry' } },
      { type: 'armTimer', timer: { kind: 'handshake' }, ms: 5000 },
      { type: 'armTimer', timer: { kind: 'connectRetry' }, ms: 0 }
    ]);
    // With no attempt left it closes, as any other attempt does.
    const [last, lastEffects] = step(again, timeout);
    expect(status(last)).toBe('closed');
    expect(lastEffects).toEqual([
      { type: 'clearTimer', timer: { kind: 'connectRetry' } },
      { type: 'stateChanged', status: 'closed', reason: 'attemptsExhausted' }
    ]);
    expect(armedTimers(last)).toEqual([]);
  });

  test('handshake timeout closes with its reason', () => {
    const [state, effects] = step(child(), {
      type: 'timer',
      timer: { kind: 'handshake' }
    });
    expect(status(state)).toBe('closed');
    expect(effects).toEqual([
      { type: 'clearTimer', timer: { kind: 'connectRetry' } },
      { type: 'stateChanged', status: 'closed', reason: 'handshakeTimeout' }
    ]);
  });
});

describe('calls', () => {
  test('ids are "<epoch>:<n>"; a call sends its request and arms its timeout', () => {
    const [state, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'add', params: { a: 1 }, timeout: 250 },
      { type: 'call', ref: 2, method: 'add', timeout: 250 }
    );
    expect(effects).toEqual([
      { type: 'send', transport: 1, message: request('P:0', 'add', { a: 1 }) },
      { type: 'armTimer', timer: { kind: 'call', ref: 1 }, ms: 250 },
      { type: 'send', transport: 1, message: request('P:1', 'add') },
      { type: 'armTimer', timer: { kind: 'call', ref: 2 }, ms: 250 }
    ]);
    expect(pendingCallCount(state)).toBe(2);
  });

  test('a call while not connected is rejected at once (R5)', () => {
    expect(
      step(parent(), { type: 'call', ref: 1, method: 'm', timeout: 1 })[1]
    ).toEqual([
      { type: 'settle', ref: 1, outcome: { ok: false, kind: 'connectionLost' } }
    ]);
    const closed = run(parent(), { type: 'dispose' })[0];
    expect(
      step(closed, { type: 'call', ref: 1, method: 'm', timeout: 1 })[1]
    ).toEqual([
      { type: 'settle', ref: 1, outcome: { ok: false, kind: 'disposed' } }
    ]);
  });

  test('a reserved method cannot be called', () => {
    const state = connectedParent();
    expect(
      step(state, { type: 'call', ref: 1, method: '$/ping', timeout: 1 })
    ).toEqual([
      state,
      [{ type: 'settle', ref: 1, outcome: { ok: false, kind: 'protocol' } }]
    ]);
  });

  test('a success settles with the raw result for the shell to validate', () => {
    const [, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1 },
      recv(1, success('P:0', { anything: true }))
    );
    expect(effects.at(-1)).toEqual({
      type: 'settle',
      ref: 1,
      outcome: { ok: true, result: { anything: true } }
    });
  });

  test.each([
    [ErrorCode.MethodNotFound, 'methodNotFound'],
    [ErrorCode.InvalidParams, 'invalidParams'],
    [ErrorCode.InternalError, 'remote'],
    [ErrorCode.HandlerError, 'remote'],
    [ErrorCode.Cancelled, 'remote'],
    [ErrorCode.InvalidRequest, 'protocol'],
    [ErrorCode.ParseError, 'protocol'],
    [42, 'remote']
  ] as const)('error code %i rejects as %s', (code, kind) => {
    expect(errorKindForCode(code)).toBe(kind);
    const [, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1 },
      recv(1, failure('P:0', code, 'no', { issues: [] }))
    );
    expect(effects.at(-1)).toEqual({
      type: 'settle',
      ref: 1,
      outcome: {
        ok: false,
        kind,
        error: { code, message: 'no', data: { issues: [] } }
      }
    });
  });

  test('abort rejects, clears the timer and sends $/cancel', () => {
    const [, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1 },
      { type: 'abort', ref: 1 }
    );
    expect(effects.slice(2)).toEqual([
      { type: 'clearTimer', timer: { kind: 'call', ref: 1 } },
      { type: 'settle', ref: 1, outcome: { ok: false, kind: 'aborted' } },
      {
        type: 'send',
        transport: 1,
        message: notification('$/cancel', { id: 'P:0' })
      }
    ]);
  });

  test('a request that could not be sent rejects the call with a transport error', () => {
    const [state, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1 },
      { type: 'sendFailed', ref: 1 }
    );
    expect(effects.slice(2)).toEqual([
      { type: 'clearTimer', timer: { kind: 'call', ref: 1 } },
      { type: 'settle', ref: 1, outcome: { ok: false, kind: 'transport' } }
    ]);
    expect(pendingCallCount(state)).toBe(0);
    expect(step(state, { type: 'sendFailed', ref: 1 })).toEqual([state, []]);
  });

  test('a failure with id null is a protocol error and settles nothing', () => {
    const state = run(connectedParent(), {
      type: 'call',
      ref: 1,
      method: 'm',
      timeout: 1
    })[0];
    const [next, effects] = step(state, recv(1, failure(null, -32600, 'bad')));
    expect(next).toBe(state);
    expect(effects).toEqual([
      expect.objectContaining({
        type: 'protocolError',
        reason: 'nullIdFailure'
      })
    ]);
  });

  test('dispose sends $/bye before closing and rejects with disposed', () => {
    const [state, effects] = run(
      connectedParent(),
      { type: 'call', ref: 1, method: 'm', timeout: 1 },
      { type: 'dispose' }
    );
    expect(effects.slice(2)).toEqual([
      { type: 'send', transport: 1, message: notification('$/bye') },
      { type: 'clearTimer', timer: { kind: 'call', ref: 1 } },
      { type: 'settle', ref: 1, outcome: { ok: false, kind: 'disposed' } },
      { type: 'closeTransport', transport: 1 },
      { type: 'stateChanged', status: 'closed', reason: 'disposed' }
    ]);
    expect(armedTimers(state)).toEqual([]);
  });
});

describe('handlers', () => {
  const started = (state: PeerState): [PeerState, number] => {
    const [next, effects] = step(state, recv(1, request('C:c0', 'work', [1])));
    const start = effects[0];
    if (start?.type !== 'startHandler') throw new Error('no handler');
    expect(start).toEqual({
      type: 'startHandler',
      handler: 0,
      method: 'work',
      params: [1]
    });
    return [next, start.handler];
  };

  test.each([
    [{ ok: true, result: 3 }, success('C:c0', 3)],
    [
      { ok: false, kind: 'methodNotFound' },
      failure('C:c0', -32601, 'Method not found')
    ],
    [
      { ok: false, kind: 'invalidParams', issues: [{ message: 'x' }] },
      failure('C:c0', -32602, 'Invalid params', { issues: [{ message: 'x' }] })
    ],
    [
      { ok: false, kind: 'threw', name: 'TypeError', message: 'boom' },
      failure('C:c0', -32000, 'boom', { name: 'TypeError' })
    ]
  ] as const)('outcome %j is answered as %j', (outcome, response) => {
    const [state, handler] = started(connectedParent());
    expect(
      step(state, { type: 'handlerSettled', handler, outcome })[1]
    ).toEqual([{ type: 'send', transport: 1, message: response }]);
  });

  test('a cancelled handler is answered -32001 once, when it settles (R6, R11)', () => {
    const [state, handler] = started(connectedParent());
    const [cancelled, aborted] = run(
      state,
      recv(1, notification('$/cancel', { id: 'C:c0' })),
      recv(1, notification('$/cancel', { id: 'C:c0' }))
    );
    expect(aborted).toEqual([{ type: 'abortHandler', handler }]);
    expect(
      step(cancelled, {
        type: 'handlerSettled',
        handler,
        outcome: { ok: true, result: 1 }
      })[1]
    ).toEqual([
      {
        type: 'send',
        transport: 1,
        message: failure('C:c0', -32001, 'Request cancelled')
      }
    ]);
  });

  test('$/cancel without an id is a protocol error', () => {
    expect(
      step(connectedParent(), recv(1, notification('$/cancel', {})))[1]
    ).toEqual([
      expect.objectContaining({
        type: 'protocolError',
        reason: 'invalidCancel'
      })
    ]);
  });

  test("a request with a running handler's id is dropped", () => {
    const [state] = started(connectedParent());
    expect(step(state, recv(1, request('C:c0', 'work')))).toEqual([
      state,
      [
        expect.objectContaining({
          type: 'protocolError',
          reason: 'duplicateRequestId'
        })
      ]
    ]);
  });

  test('a handler whose session ended is aborted and its late settle sends nothing', () => {
    const [state, handler] = started(connectedParent());
    const [lost, effects] = step(state, recv(1, notification('$/bye')));
    expect(effects).toContainEqual({ type: 'abortHandler', handler });
    expect(status(lost)).toBe('reconnecting');
    expect(
      step(lost, {
        type: 'handlerSettled',
        handler,
        outcome: { ok: true, result: 1 }
      })
    ).toEqual([lost, []]);
  });
});

describe('reserved and user methods on a session', () => {
  test('$/ping is answered with null at once, without a handler', () => {
    expect(
      step(connectedChild(), recv(7, request('P:5', '$/ping')))[1]
    ).toEqual([{ type: 'send', transport: 7, message: success('P:5', null) }]);
  });

  test('another reserved request is method-not-found; a reserved notification is dropped', () => {
    const state = connectedChild();
    expect(step(state, recv(7, request(1, '$/connect')))[1]).toEqual([
      expect.objectContaining({
        type: 'protocolError',
        reason: 'unexpectedMethod'
      }),
      {
        type: 'send',
        transport: 7,
        message: failure(1, -32601, 'Method not found')
      }
    ]);
    expect(step(state, recv(7, notification('$/ping')))).toEqual([
      state,
      [
        expect.objectContaining({
          type: 'protocolError',
          reason: 'unexpectedMethod'
        })
      ]
    ]);
  });

  test('user notifications go out only while connected and are delivered inbound', () => {
    expect(
      step(connectedChild(), {
        type: 'notify',
        method: 'log',
        params: { line: 'x' }
      })[1]
    ).toEqual([
      {
        type: 'send',
        transport: 7,
        message: notification('log', { line: 'x' })
      }
    ]);
    expect(step(child(), { type: 'notify', method: 'log' })[1]).toEqual([]);
    expect(
      step(connectedChild(), recv(7, notification('log', ['y'])))[1]
    ).toEqual([{ type: 'deliverNotification', method: 'log', params: ['y'] }]);
  });

  test('$/tree messages go out only while connected and are delivered inbound in order', () => {
    const params = { op: 'ask', req: 'x:1' };
    expect(step(connectedChild(), { type: 'treeSend', params })[1]).toEqual([
      { type: 'send', transport: 7, message: notification('$/tree', params) }
    ]);
    expect(step(child(), { type: 'treeSend', params })[1]).toEqual([]);
    expect(
      step(connectedChild(), recv(7, notification('$/tree', params)))[1]
    ).toEqual([{ type: 'deliverTree', params }]);
    // Not from the current session: dropped like any other message (E1).
    const state = connectedChild();
    expect(step(state, recv(8, notification('$/tree', params)))).toEqual([
      state,
      []
    ]);
    // Reserved: a user notification cannot use the name.
    expect(
      step(connectedChild(), { type: 'notify', method: '$/tree', params })[1]
    ).toEqual([]);
  });

  test('messages from another transport are dropped (R2)', () => {
    const state = connectedChild();
    expect(step(state, recv(8, request('P:0', 'work')))).toEqual([state, []]);
  });
});

describe('invalid inbound messages', () => {
  const invalid = (request: boolean): Inbound => ({
    ok: false,
    error: {
      code: -32600,
      id: 'x',
      message: 'params must be an array or object',
      request
    },
    request
  });

  test('an invalid request on the session is answered -32600; nothing changes', () => {
    const state = connectedChild();
    expect(
      step(state, { type: 'received', transport: 7, inbound: invalid(true) })
    ).toEqual([
      state,
      [
        expect.objectContaining({
          type: 'protocolError',
          reason: 'invalidMessage'
        }),
        {
          type: 'send',
          transport: 7,
          message: failure('x', -32600, 'params must be an array or object')
        }
      ]
    ]);
  });

  test('an invalid response is reported, never answered', () => {
    const state = connectedChild();
    expect(
      step(state, { type: 'received', transport: 7, inbound: invalid(false) })
    ).toEqual([
      state,
      [
        expect.objectContaining({
          type: 'protocolError',
          reason: 'invalidMessage'
        })
      ]
    ]);
  });

  test('an invalid request on a stale transport or the handshake path is reported, not answered', () => {
    const state = connectedChild();
    expect(
      step(state, { type: 'received', transport: 8, inbound: invalid(true) })[1]
    ).toEqual([expect.objectContaining({ type: 'protocolError' })]);
    expect(
      step(state, { type: 'handshakeReceived', inbound: invalid(true) })[1]
    ).toEqual([expect.objectContaining({ type: 'protocolError' })]);
  });
});

describe('heartbeat', () => {
  test('a tick sends one $/ping at a time; a null answer re-arms the timeout', () => {
    const tick: PeerEvent = { type: 'timer', timer: { kind: 'heartbeat' } };
    const [pinging, first] = run(connectedParent(HB), tick, tick);
    expect(first).toEqual([
      { type: 'send', transport: 1, message: request('P:0', '$/ping') },
      { type: 'armTimer', timer: { kind: 'heartbeat' }, ms: 100 },
      { type: 'armTimer', timer: { kind: 'heartbeat' }, ms: 100 }
    ]);
    expect(step(pinging, recv(1, success('P:0', null)))[1]).toEqual([
      { type: 'armTimer', timer: { kind: 'heartbeatTimeout' }, ms: 300 }
    ]);
  });

  test('an answer other than null is a protocol error and does not count', () => {
    const [pinging] = run(connectedParent(HB), {
      type: 'timer',
      timer: { kind: 'heartbeat' }
    });
    const [next, effects] = step(pinging, recv(1, success('P:0', 'pong')));
    expect(effects).toEqual([
      expect.objectContaining({ type: 'protocolError', reason: 'invalidPong' })
    ]);
    // #82 finding 3: the ping stays unanswered, so the next tick sends no
    // new one and the timeout is not re-armed: it ends the session.
    expect(next).toBe(pinging);
    expect(
      step(next, { type: 'timer', timer: { kind: 'heartbeat' } })[1]
    ).toEqual([{ type: 'armTimer', timer: { kind: 'heartbeat' }, ms: 100 }]);
    const [after] = step(next, {
      type: 'timer',
      timer: { kind: 'heartbeatTimeout' }
    });
    expect(status(after)).toBe('reconnecting');
  });

  test('an error answer to $/ping does not count either (#82 finding 3)', () => {
    const [pinging] = run(connectedParent(HB), {
      type: 'timer',
      timer: { kind: 'heartbeat' }
    });
    const [next, effects] = step(
      pinging,
      recv(1, failure('P:0', -32601, 'Method not found'))
    );
    expect(next).toBe(pinging);
    expect(effects).toEqual([
      expect.objectContaining({ type: 'protocolError', reason: 'invalidPong' })
    ]);
  });

  test('the timeout ends the session: parent waits, child reconnects (R10), each tells the other (R18)', () => {
    const timeout: PeerEvent = {
      type: 'timer',
      timer: { kind: 'heartbeatTimeout' }
    };
    const [parentState, parentEffects] = step(connectedParent(HB), timeout);
    expect(status(parentState)).toBe('reconnecting');
    expect(parentEffects[0]).toEqual({
      type: 'send',
      transport: 1,
      message: notification('$/bye', { suspended: true })
    });
    const [state, effects] = step(connectedChild({ heartbeat: HB }), timeout);
    expect(status(state)).toBe('reconnecting');
    expect(effects).toEqual([
      {
        type: 'send',
        transport: 7,
        message: notification('$/bye', { suspended: true })
      },
      { type: 'clearTimer', timer: { kind: 'heartbeat' } },
      { type: 'clearTimer', timer: { kind: 'heartbeatTimeout' } },
      { type: 'closeTransport', transport: 7 },
      { type: 'armTimer', timer: { kind: 'handshake' }, ms: 5000 },
      { type: 'armTimer', timer: { kind: 'connectRetry' }, ms: 0 },
      { type: 'stateChanged', status: 'reconnecting' }
    ]);
  });
  test("endNoticed (the other page's Web Lock) is the same step, also without a heartbeat", () => {
    const timeout: PeerEvent = {
      type: 'timer',
      timer: { kind: 'heartbeatTimeout' }
    };
    expect(
      step(connectedChild({ heartbeat: HB }), {
        type: 'endNoticed',
        transport: 7
      })
    ).toEqual(step(connectedChild({ heartbeat: HB }), timeout));
    const [state, effects] = step(connectedParent(), {
      type: 'endNoticed',
      transport: 1
    });
    expect(status(state)).toBe('reconnecting');
    expect(effects[0]).toEqual({
      type: 'send',
      transport: 1,
      message: notification('$/bye', { suspended: true })
    });
    // A session that is already over: nothing.
    const stale = connectedParent();
    expect(step(stale, { type: 'endNoticed', transport: 2 })).toEqual([
      stale,
      []
    ]);
  });
});
