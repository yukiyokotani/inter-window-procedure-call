import { act, cleanup, renderHook } from '@testing-library/react';
import * as v from 'valibot';
import { afterEach, expect, it, vi } from 'vitest';

import type { Bus } from '../bus';
import { defineContract } from '../contract';
import type { Iwpc } from '../iwpc';
import type { PeerStatus, StateListener } from '../peer';
import { useBus, usePeerState } from '../react';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function fakeIwpc() {
  const created: { closed: boolean }[] = [];
  const iwpc = {
    bus: vi.fn(() => {
      const rec = { closed: false };
      created.push(rec);
      return {
        emit: {},
        on: {},
        close() {
          rec.closed = true;
        }
      } as unknown as Bus<never>;
    })
  } as unknown as Iwpc;
  return { iwpc, created };
}

// REDTEAM: useBus with a contract written inline (a natural way to call a
// hook) silently never returns a bus. Each render makes a new lifecycle
// store (useMemo dep `contract` changed) whose snapshot is `null`. The first
// store's subscribe opens a bus and fires its listener; React re-renders, the
// new store's snapshot is also `null`, so React bails out of that render and
// discards its effects. Result: `useBus` returns `null` forever while the
// first store's bus stays open (unused BroadcastChannel) until unmount, and
// useBusListener never subscribes. No warning. Expected: the bus is returned
// (or at least a dev warning about the unstable contract).
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it.fails('useBus with an inline contract returns a bus', async () => {
  const { iwpc, created } = fakeIwpc();
  const { result } = renderHook(() =>
    useBus(
      iwpc,
      'inline',
      defineContract({ tick: { params: v.object({ n: v.number() }) } })
    )
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  // One bus was opened and is still open...
  expect(created).toHaveLength(1);
  expect(created[0]?.closed).toBe(false);
  // ...but the component never gets it.
  expect(result.current).not.toBeNull();
});

// REDTEAM: changing `name` of useBus (a legitimate prop change) closes the old
// bus correctly, but the component renders once with `bus === null` in
// between, i.e. a prop change makes the bus "disappear" for a render.
// Recorded for completeness: asserts the transient null.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it.fails('useBus does not render null when its name changes', () => {
  const { iwpc, created } = fakeIwpc();
  const contract = defineContract({
    tick: { params: v.object({ n: v.number() }) }
  });
  const seen: (Bus<typeof contract> | null)[] = [];
  const { rerender } = renderHook(
    ({ name }: { name: string }) => {
      const bus = useBus(iwpc, name, contract);
      seen.push(bus);
      return bus;
    },
    { initialProps: { name: 'a' } }
  );
  seen.length = 0;
  rerender({ name: 'b' });
  expect(created[0]?.closed).toBe(true);
  expect(seen).not.toContain(null);
});

// REDTEAM: usePeerState passes a fresh `subscribe` closure to
// useSyncExternalStore on every render, so React unsubscribes and
// resubscribes to the peer on every re-render of the host component.
// Expected: one onStateChange subscription for a stable peer.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it.fails('usePeerState does not resubscribe on every render', () => {
  const listeners = new Set<StateListener>();
  let subscribeCalls = 0;
  const peer = {
    state: 'connected' as PeerStatus,
    onStateChange(listener: StateListener) {
      subscribeCalls++;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  const { rerender } = renderHook(
    ({ n }: { n: number }) => {
      expect(n).toBeGreaterThanOrEqual(0);
      return usePeerState(peer);
    },
    { initialProps: { n: 0 } }
  );
  for (let n = 1; n <= 5; n++) rerender({ n });
  expect(listeners.size).toBe(1);
  expect(subscribeCalls).toBe(1);
});
