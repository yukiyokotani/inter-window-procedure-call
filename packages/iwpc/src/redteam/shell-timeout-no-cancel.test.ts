import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import type { Peer } from '../peer';
import { createMemoryTransportPair } from '../transport';

/**
 * A caller-side timeout sends no `$/cancel` (step.ts `onCallFailed`:
 * `settleError` only). The callee's handler keeps running, holding its
 * `HandlerEntry` and its slot in the core's running list, until it settles or
 * the session ends. A handler that never settles therefore leaks once per
 * timed-out call for the whole life of the session (unbounded with retries).
 */

const api = defineContract({ hang: { result: v.number() } });
const none = defineContract({});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('caller timeout does not reach the callee', () => {
  // REDTEAM: after the caller rejects with IwpcTimeoutError, the callee's
  // `ctx.signal` should abort (as for `signal` aborts), releasing the handler.
  // Observed: 0 of 50 handlers aborted; all 50 stay live until the session ends.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/43
  // Fixed (#43, R17): a timeout sends `$/cancel`, as an abort does.
  it('timed-out calls abort their remote handlers', async () => {
    let live = 0;
    const [a, b] = createMemoryTransportPair();
    const childIwpc = createIwpc(window, {
      serve: implement(api, {
        hang: (_p, ctx) =>
          new Promise<number>(() => {
            live++;
            ctx.signal.addEventListener('abort', () => live--);
          })
      }) as unknown as Implementation<ContractDefinition>
    });
    const parentIwpc = createIwpc(window);
    const pp = parentIwpc.connect(a, { remote: api, role: 'parent' });
    void childIwpc.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = (await pp) as Peer<typeof api>;
    const calls = Array.from({ length: 50 }, () =>
      peer.call.hang({ timeout: 10 }).catch((e: Error) => e.name)
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(new Set(await Promise.all(calls))).toEqual(
      new Set(['IwpcTimeoutError'])
    );
    try {
      expect(live).toBe(0);
    } finally {
      parentIwpc.dispose();
      childIwpc.dispose();
    }
  });
});
