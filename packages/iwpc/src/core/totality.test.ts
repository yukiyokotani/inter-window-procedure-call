// @vitest-environment node
/**
 * `step` is total: for every state the explorer reaches (both roles, with
 * the `$/ping` exchange on) and a catalogue of events that make no sense in
 * it, it returns without throwing, and stale or unknown references are
 * exact no-ops (`[state, []]`).
 */
import { describe, expect, test } from 'vitest';

import { failure, notification, request, success } from '../wire';
import type { JsonRpcMessage, ParsedMessage } from '../wire';
import { explore } from './model/explorer';
import { step } from './step';
import type { Inbound, PeerEvent, PeerState } from './types';

const STALE = 999;

function parsed(message: JsonRpcMessage): ParsedMessage {
  if ('method' in message) {
    return 'id' in message
      ? { kind: 'request', ...message }
      : { kind: 'notification', ...message };
  }
  return 'result' in message
    ? { kind: 'success', ...message }
    : { kind: 'failure', ...message };
}

const ok = (message: JsonRpcMessage): Inbound => ({
  ok: true,
  message: parsed(message)
});

function hostile(): unknown[] {
  const revocable = Proxy.revocable({}, {});
  revocable.revoke();
  const throwing = new Proxy(
    {},
    {
      get() {
        throw new Error('getter');
      },
      has() {
        throw new Error('has');
      }
    }
  );
  return [revocable.proxy, throwing, null, 7, 'x', [], { id: {} }];
}

/** Events that are stale or unknown in every state: each must be `[state, []]`. */
const noOps: readonly PeerEvent[] = [
  { type: 'abort', ref: STALE },
  { type: 'sendFailed', ref: STALE },
  {
    type: 'handlerSettled',
    handler: STALE,
    outcome: { ok: true, result: null }
  },
  { type: 'timer', timer: { kind: 'call', ref: STALE } },
  { type: 'transportClosed', transport: STALE },
  { type: 'endNoticed', transport: STALE },
  ...[
    request('p:0', 'm'),
    request('p:1', '$/ping'),
    notification('$/bye'),
    notification('$/cancel', { id: 'c1:0' }),
    success('p:0', null),
    failure('c1:0', -32001, 'x')
  ].map((m): PeerEvent => ({
    type: 'received',
    transport: STALE,
    inbound: ok(m)
  }))
];

/** Anything else odd: must not throw. */
function oddEvents(): PeerEvent[] {
  const events: PeerEvent[] = [
    { type: 'dispose' },
    { type: 'call', ref: STALE + 1, method: '$/x', timeout: 1 },
    { type: 'notify', method: '$/bye' },
    { type: 'notify', method: 'log' },
    { type: 'treeSend', params: { op: 'ask', req: 'x' } },
    { type: 'treeSend', params: [] },
    { type: 'timer', timer: { kind: 'handshake' } },
    { type: 'timer', timer: { kind: 'connectRetry' } },
    { type: 'timer', timer: { kind: 'heartbeat' } },
    { type: 'timer', timer: { kind: 'heartbeatTimeout' } },
    {
      type: 'received',
      transport: STALE,
      inbound: {
        ok: false,
        error: { code: -32600, id: null, message: 'x', request: true },
        request: true
      }
    },
    {
      type: 'handshakeReceived',
      inbound: {
        ok: false,
        error: { code: -32600, id: 1, message: 'x', request: true },
        request: true
      }
    },
    { type: 'handshakeReceived', inbound: ok(failure('c1:1', -32602, 'no')) },
    { type: 'handshakeReceived', inbound: ok(notification('$/connect')) }
  ];
  for (const value of hostile()) {
    events.push(
      {
        type: 'handshakeReceived',
        inbound: {
          ok: true,
          message: {
            kind: 'request',
            jsonrpc: '2.0',
            id: 'z:1',
            method: '$/connect',
            params: value as never
          }
        },
        offered: STALE
      },
      {
        type: 'handshakeReceived',
        inbound: {
          ok: true,
          message: {
            kind: 'success',
            jsonrpc: '2.0',
            id: 'c1:1',
            result: value
          }
        },
        offered: STALE
      }
    );
    for (const transport of [1, 2, STALE]) {
      events.push({
        type: 'received',
        transport,
        inbound: {
          ok: true,
          message: {
            kind: 'notification',
            jsonrpc: '2.0',
            method: '$/cancel',
            params: value as never
          }
        }
      });
    }
  }
  return events;
}

describe('step is total', () => {
  // About 25 s alone since R20 added the `$/ready` step, and slower on CI
  // runners, so it has its own timeout.
  test('over every reachable state of both roles', () => {
    const states = new Map<string, PeerState>();
    const collect = (world: { parent: PeerState; child: PeerState }): void => {
      for (const state of [world.parent, world.child]) {
        states.set(JSON.stringify(state), state);
      }
    };
    const base = {
      maxEpoch: 1,
      maxAttempts: 1,
      maxSends: 1,
      parentCalls: 1,
      childCalls: 0,
      maxFaults: 0,
      heartbeat: true
    };
    for (const bounds of [
      base,
      { ...base, maxEpoch: 2, parentCalls: 0 },
      { ...base, maxAttempts: 2, parentCalls: 0 },
      { ...base, maxFaults: 1, childCalls: 1, heartbeat: false }
    ]) {
      explore({ bounds, pings: 1, check: [], observe: collect });
    }
    expect(states.size).toBeGreaterThan(100);
    const odd = oddEvents();
    for (const state of states.values()) {
      for (const event of noOps) {
        expect(step(state, event)).toEqual([state, []]);
      }
      for (const event of odd) {
        expect(() => step(state, event)).not.toThrow();
      }
    }
  }, 120_000);
});
