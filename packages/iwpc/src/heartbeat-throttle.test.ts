import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import { createIwpc } from './iwpc';
import type { Peer } from './peer';
import { createMemoryTransportPair } from './transport';
import type { Transport } from './transport';

/**
 * A page whose timers are throttled (a hidden tab wakes up once a minute)
 * runs the heartbeat tick and the heartbeat timeout back to back: the ping
 * just sent has had no time to be answered. The timeout counts only once a
 * ping has gone unanswered for `timeout - interval` (#36).
 *
 * Timers here only fire at multiples of `PERIOD` (as `throttleTimers` in
 * `browser/lab.ts` does in real pages); messages are not throttled and take
 * 10 ms each way, as a message between two windows is a task of its own.
 */

const api = defineContract({ echo: { result: v.number() } });
const none = defineContract({});
const HB = { interval: 100, timeout: 300 };
const PERIOD = 5_000;

let raw: typeof setTimeout;

beforeEach(() => {
  vi.useFakeTimers();
  raw = globalThis.setTimeout;
});
afterEach(() => {
  globalThis.setTimeout = raw;
  vi.useRealTimers();
});

function throttle(): void {
  globalThis.setTimeout = ((fn: () => void, ms = 0) => {
    const now = Date.now();
    const due = Math.ceil((now + ms) / PERIOD) * PERIOD;
    return raw(fn, due - now);
  }) as typeof setTimeout;
}

/** A transport whose messages arrive 10 ms after they are sent (or never, once `mute`d). */
function slow(inner: Transport): Transport & { mute(): void } {
  let muted = false;
  return {
    send: (m, t) => {
      if (muted) return;
      raw(() => {
        if (!inner.closed) inner.send(m, t);
      }, 10);
    },
    onMessage: (l) => inner.onMessage(l),
    onClose: (l) => inner.onClose(l),
    close: () => inner.close(),
    get closed() {
      return inner.closed;
    },
    mute: () => (muted = true)
  };
}

async function pair(heartbeat: { parent?: boolean; child?: boolean }) {
  const [a, b] = createMemoryTransportPair();
  const childEnd = slow(b);
  const parentIwpc = createIwpc(window);
  const childIwpc = createIwpc(window, {
    serve: implement(api, {
      echo: () => 1
    }) as unknown as Implementation<ContractDefinition>
  });
  const pp = parentIwpc.connect(slow(a), {
    remote: api,
    role: 'parent',
    heartbeat: heartbeat.parent === true ? HB : undefined
  });
  const cp = childIwpc.connect(childEnd, {
    remote: none,
    role: 'child',
    heartbeat: heartbeat.child === true ? HB : undefined
  });
  await vi.advanceTimersByTimeAsync(50);
  const parent = (await pp) as Peer<typeof api>;
  const child = await cp;
  const states: [number, string][] = [];
  const t0 = Date.now();
  parent.onStateChange((s) => states.push([Date.now() - t0, `parent:${s}`]));
  child.onStateChange((s) => states.push([Date.now() - t0, `child:${s}`]));
  return {
    parent,
    states,
    mute: () => childEnd.mute(),
    dispose() {
      parentIwpc.dispose();
      childIwpc.dispose();
    }
  };
}

describe('heartbeat with throttled timers (#36)', () => {
  it('a healthy peer stays connected across late wake-ups, heartbeat on both sides', async () => {
    const p = await pair({ parent: true, child: true });
    throttle();
    await vi.advanceTimersByTimeAsync(6 * PERIOD);
    try {
      expect(p.states).toEqual([]);
      const answer = p.parent.call.echo();
      await vi.advanceTimersByTimeAsync(PERIOD);
      expect(await answer).toBe(1);
    } finally {
      p.dispose();
    }
  });

  it('the same with a heartbeat on one side only', async () => {
    const p = await pair({ parent: true });
    throttle();
    await vi.advanceTimersByTimeAsync(6 * PERIOD);
    try {
      expect(p.states).toEqual([]);
    } finally {
      p.dispose();
    }
  });

  it('throttled, a peer that never answers is still lost at the next wake-up after the grace', async () => {
    const p = await pair({ parent: true });
    throttle();
    p.mute();
    await vi.advanceTimersByTimeAsync(3 * PERIOD);
    try {
      // Over `connect()` a lost session closes the peer (#82, finding 12).
      expect(p.states[0]?.[1]).toBe('parent:closed');
      expect(p.states[0]?.[0]).toBeLessThanOrEqual(2 * PERIOD);
    } finally {
      p.dispose();
    }
  });

  it('unthrottled, a peer that stops answering is lost within `timeout` of its last answer', async () => {
    const p = await pair({ parent: true });
    p.mute();
    await vi.advanceTimersByTimeAsync(1_000);
    try {
      // Over `connect()` a lost session closes the peer (#82, finding 12).
      expect(p.states[0]?.[1]).toBe('parent:closed');
      // The last answer came at most one round trip before muting.
      expect(p.states[0]?.[0]).toBeLessThanOrEqual(HB.timeout);
    } finally {
      p.dispose();
    }
  });
});
