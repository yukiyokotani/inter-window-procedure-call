import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import { createIwpc } from '../iwpc';
import { createMemoryTransportPair } from '../transport';

/**
 * Over `iwpc.connect()` the handshake and the session share one transport.
 * Fixed (#38, R16): `$/connect` ids are now `<epoch>:c<attempt>`, and the
 * model's IdSpaces invariant keeps them apart from request ids. Before, the
 * child's `$/connect` id was `<epoch>:1` (step.ts `connectId`) and its
 * session request ids are `<epoch>:<nextSeq>` starting at 0 (step.ts
 * `wireId`). So the child's second session request also has id `<epoch>:1`,
 * and `transportHandshake` (connect/transport.ts `isHandshake`, child branch:
 * `connectIds.has(message.id)`) routes its response to the handshake path,
 * where it is dropped as an invalid `$/connect` result.
 */

const parentApi = defineContract({
  add: { params: v.object({ a: v.number() }), result: v.number() }
});
const none = defineContract({});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

async function connected(childHeartbeat?: {
  interval: number;
  timeout: number;
}) {
  const [a, b] = createMemoryTransportPair();
  const parentErrors: string[] = [];
  const childErrors: string[] = [];
  const parentIwpc = createIwpc(window, {
    serve: implement(parentApi, { add: ({ a: x }) => x + 1 }),
    onProtocolError: (e) => parentErrors.push(e.reason)
  });
  const childIwpc = createIwpc(window, {
    onProtocolError: (e) => childErrors.push(e.reason)
  });
  const pp = parentIwpc.connect(a, { remote: none, role: 'parent' });
  const cp = childIwpc.connect(b, {
    remote: parentApi,
    role: 'child',
    timeout: 1_000,
    heartbeat: childHeartbeat
  });
  await vi.advanceTimersByTimeAsync(0);
  const parent = await pp;
  const child = await cp;
  return { parent, child, parentIwpc, childIwpc, childErrors };
}

describe('connect(): child request ids collide with its $/connect id', () => {
  // REDTEAM: the child's second call over `connect()` should resolve with the
  // parent's answer (3). Observed: the response `{ id: '<epoch>:1', result: 3 }`
  // is taken for a `$/connect` result (child reports `invalidConnectResult`),
  // the call stays pending and rejects with IwpcTimeoutError after its timeout.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/38
  // Fixed (#38).
  it('the child can make a second call to the parent', async () => {
    const s = await connected();
    const first = s.child.call.add({ a: 1 }).catch((e: Error) => e.name);
    await vi.advanceTimersByTimeAsync(0);
    expect(await first).toBe(2);
    const second = s.child.call.add({ a: 2 }).catch((e: Error) => e.name);
    await vi.advanceTimersByTimeAsync(0);
    const settled = await Promise.race([second, Promise.resolve('PENDING')]);
    try {
      expect(s.childErrors).toEqual([]);
      expect(settled).toBe(3);
    } finally {
      await vi.advanceTimersByTimeAsync(2_000);
      s.parentIwpc.dispose();
      s.childIwpc.dispose();
    }
  });

  // REDTEAM: a healthy in-memory link with a child-side heartbeat should stay
  // connected. Observed: the answer to the child's second `$/ping` (id
  // `<epoch>:1`) is swallowed by the handshake, the heartbeat times out, the
  // child cannot reconnect (`maxAttempts: 1`) and both ends close
  // (child `attemptsExhausted`, parent `transportClosed`) within ~400 ms.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/38
  // Fixed (#38).
  it('a child-side heartbeat keeps a healthy connect() session alive', async () => {
    const s = await connected({ interval: 100, timeout: 300 });
    await vi.advanceTimersByTimeAsync(1_000);
    try {
      expect(s.child.state).toBe('connected');
      expect(s.parent.state).toBe('connected');
    } finally {
      s.parentIwpc.dispose();
      s.childIwpc.dispose();
    }
  });
});
