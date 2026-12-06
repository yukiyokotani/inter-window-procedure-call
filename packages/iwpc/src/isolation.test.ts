import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import { createIwpc } from './iwpc';
import type { Peer } from './peer';
import { createMemoryTransportPair } from './transport';

/**
 * Several children per parent. The model has one parent and one child;
 * this is the evidence that it composes: the peers of one `createIwpc`
 * share no mutable protocol state, so each parent–child pair is the
 * modelled system on its own.
 *
 * What the peers of one instance share is `serve` (one implementation; a
 * handler learns its caller from `ctx.peer`), the options and the instance's
 * set of live peers. Each peer has its own `step` state, epoch, transports,
 * timers, calls and handlers (`createPeer`; `peer.ts` keeps no module
 * state). The test checks it differentially: child B's observable trace
 * (its states, the parent's peer for B, call outcomes, handler signals and
 * callers on the parent's side) must be identical with and without seeded
 * noise from other children of the same parent: calls, aborts, transport
 * loss, dispose, duplicated and hostile messages, `$/bye` and `$/connect`.
 */

const parentApi = defineContract({
  who: { result: v.string() },
  wait: { params: v.object({ ms: v.number() }), result: v.number() }
});
const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() }
});

type Trace = string[];

/** Mulberry32: a small seeded PRNG, so a failing seed can be replayed. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function run(seed: number | null): Promise<Trace> {
  const trace: Trace = [];
  const now = (): number => Date.now() - start;
  const start = Date.now();
  const note = (line: string): void => void trace.push(`${now()} ${line}`);
  const names = new Map<unknown, string>();
  const parentIwpc = createIwpc(window, {
    serve: implement(parentApi, {
      who: (_p, ctx) => names.get(ctx.peer) ?? '?',
      wait: ({ ms }, ctx) =>
        new Promise<number>((resolve, reject) => {
          const caller = names.get(ctx.peer) ?? '?';
          const timer = setTimeout(() => resolve(ms), ms);
          ctx.signal.addEventListener('abort', () => {
            clearTimeout(timer);
            if (caller === 'B') note('parent: B handler aborted');
            reject(ctx.signal.reason);
          });
        })
    }) as unknown as Implementation<ContractDefinition>
  });
  const childServe = implement(childApi, {
    echo: ({ text }) => text
  }) as unknown as Implementation<ContractDefinition>;

  /** A child page with its own iwpc instance, connected to the parent. */
  const child = async (name: string) => {
    const [up, down] = createMemoryTransportPair();
    const childIwpc = createIwpc(window, { serve: childServe });
    const fromParent = parentIwpc.connect(up, {
      remote: childApi,
      role: 'parent',
      timeout: 500
    });
    const toParent = childIwpc.connect(down, {
      remote: parentApi,
      role: 'child',
      timeout: 500
    });
    await vi.advanceTimersByTimeAsync(0);
    const [ofChild, ofParent] = await Promise.all([fromParent, toParent]);
    names.set(ofChild, name);
    return {
      parentSide: ofChild as Peer<typeof childApi>,
      childSide: ofParent as Peer<typeof parentApi>,
      up,
      down,
      childIwpc
    };
  };

  const a = await child('A');
  const b = await child('B');
  const c = await child('C');
  b.childSide.onStateChange((s, r) => note(`B: ${s} ${r ?? ''}`));
  b.parentSide.onStateChange((s, r) => note(`parent's B: ${s} ${r ?? ''}`));
  const outcome = (label: string, p: Promise<unknown>): void => {
    p.then(
      (value) => note(`${label} -> ${String(value)}`),
      (error: unknown) =>
        note(`${label} !> ${(error as Error).constructor.name}`)
    );
  };

  // B's script (the observed pair).
  setTimeout(() => outcome('B who', b.childSide.call.who()), 5);
  setTimeout(() => {
    const controller = new AbortController();
    outcome(
      'B wait 50',
      b.childSide.call.wait({ ms: 50 }, { signal: controller.signal })
    );
    setTimeout(() => controller.abort(), 20);
  }, 10);
  setTimeout(
    () => outcome('parent echo B', b.parentSide.call.echo({ text: 'b' })),
    15
  );
  setTimeout(() => outcome('B wait 30', b.childSide.call.wait({ ms: 30 })), 40);
  setTimeout(() => outcome('B who again', b.childSide.call.who()), 120);

  if (seed !== null) {
    const random = prng(seed);
    const at = (): number => Math.floor(random() * 110);
    const ignore = (p: Promise<unknown>): void => void p.catch(() => {});
    const raw = (message: unknown): void => {
      if (!c.down.closed) c.down.send(message);
    };
    for (let i = 0; i < 6; i++) {
      const kind = Math.floor(random() * 10);
      setTimeout(() => {
        switch (kind) {
          case 0:
            ignore(a.childSide.call.wait({ ms: Math.floor(random() * 60) }));
            break;
          case 1: {
            const controller = new AbortController();
            ignore(
              a.childSide.call.wait({ ms: 80 }, { signal: controller.signal })
            );
            setTimeout(() => controller.abort(), Math.floor(random() * 30));
            break;
          }
          case 2:
            ignore(a.parentSide.call.echo({ text: 'a' }));
            break;
          case 3:
            // A's page goes away without a word: its transport closes.
            a.down.close();
            break;
          case 4:
            a.childIwpc.dispose();
            break;
          case 5:
            c.parentSide.close();
            break;
          case 6:
            // A request with the id B's call will use, a duplicate of it,
            // and a cancel for it, all from C.
            for (const message of [
              { jsonrpc: '2.0', id: 'x:1', method: 'wait', params: { ms: 5 } },
              { jsonrpc: '2.0', id: 'x:1', method: 'wait', params: { ms: 5 } },
              { jsonrpc: '2.0', method: '$/cancel', params: { id: 'x:1' } }
            ])
              raw(message);
            break;
          case 7:
            raw({ jsonrpc: '2.0', method: '$/bye' });
            break;
          case 8:
            raw({
              jsonrpc: '2.0',
              id: 'evil:1',
              method: '$/connect',
              params: { protocol: 1, epoch: 'evil' }
            });
            break;
          default:
            raw({ hostile: true, jsonrpc: '2.0', id: {} });
            break;
        }
      }, at());
    }
  }

  for (let t = 0; t < 200; t++) await vi.advanceTimersByTimeAsync(1);
  note(`end: B ${b.childSide.state}, parent's B ${b.parentSide.state}`);
  parentIwpc.dispose();
  for (const x of [a, b, c]) x.childIwpc.dispose();
  await vi.advanceTimersByTimeAsync(10);
  return trace;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('peers of one parent are isolated', () => {
  it("B's trace is the same whatever its siblings do", async () => {
    const baseline = await run(null);
    // The observed pair did what its script says.
    expect(baseline).toContain('5 B who -> B');
    expect(baseline).toContain('30 parent: B handler aborted');
    expect(baseline.some((l) => l.includes('B wait 30 -> 30'))).toBe(true);
    expect(baseline).toContain("200 end: B connected, parent's B connected");
    for (let seed = 1; seed <= 60; seed++) {
      expect({ seed, trace: await run(seed) }).toEqual({
        seed,
        trace: baseline
      });
    }
  }, 60_000);
});
