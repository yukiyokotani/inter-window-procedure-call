import { act, cleanup, renderHook } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import * as v from 'valibot';
import { afterEach, expect, it, vi } from 'vitest';

import type { Bus } from '../bus';
import { defineContract, implement } from '../contract';
import type { Iwpc } from '../iwpc';
import type { PeerStatus, StateListener } from '../peer';
import {
  useBus,
  useBusListener,
  useIwpc,
  useParent,
  usePeerState
} from './index';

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

// An inline contract (a new object every render) must not matter: the bus is
// keyed on `iwpc` and `name`, and the contract is read when it opens.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it('useBus with an inline contract returns a bus', async () => {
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

// Changing `name` closes the old bus, but the component never renders
// without a bus in between.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it('useBus does not render null when its name changes', () => {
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

// One onStateChange subscription for a stable peer, however often the host
// component re-renders.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/48
it('usePeerState does not resubscribe on every render', () => {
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

const strict = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

// Every hook is robust to arguments that change identity on every render
// (inline contracts, option objects, listeners), also under StrictMode.
const tickContract = () =>
  defineContract({ tick: { params: v.object({ n: v.number() }) } });

it('useBus under StrictMode with an inline contract ends with one open bus', async () => {
  const { iwpc, created } = fakeIwpc();
  const { result, unmount } = renderHook(
    () => useBus(iwpc, 'strict', tickContract()),
    { wrapper: strict }
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 20));
  });
  expect(result.current).not.toBeNull();
  expect(created.filter((rec) => !rec.closed)).toHaveLength(1);
  unmount();
  expect(created.every((rec) => rec.closed)).toBe(true);
});

it('useBus closes its bus when iwpc goes away and when the component unmounts', () => {
  const { iwpc, created } = fakeIwpc();
  const { result, rerender, unmount } = renderHook(
    ({ current }: { current: Iwpc | null }) =>
      useBus(current, 'x', tickContract()),
    { initialProps: { current: iwpc as Iwpc | null } }
  );
  expect(result.current).not.toBeNull();
  rerender({ current: null });
  expect(result.current).toBeNull();
  expect(created[0]?.closed).toBe(true);
  rerender({ current: iwpc });
  expect(result.current).not.toBeNull();
  unmount();
  expect(created.every((rec) => rec.closed)).toBe(true);
});

it('useBusListener with an inline listener subscribes once and calls the latest', () => {
  let subscriptions = 0;
  const handlers = new Set<(params: unknown) => void>();
  const bus = {
    emit: {},
    on: {
      tick: (listener: (params: unknown) => void) => {
        subscriptions++;
        handlers.add(listener);
        return () => handlers.delete(listener);
      }
    },
    close() {}
  } as unknown as Bus<ReturnType<typeof tickContract>>;
  const calls: string[] = [];
  const { rerender } = renderHook(
    ({ label }: { label: string }) =>
      useBusListener(bus, 'tick', ({ n }) => calls.push(`${label}:${n}`)),
    { initialProps: { label: 'a' }, wrapper: strict }
  );
  rerender({ label: 'b' });
  rerender({ label: 'c' });
  // At most StrictMode's subscribe, unsubscribe, subscribe; never one per render.
  expect(subscriptions).toBeLessThanOrEqual(2);
  expect(handlers.size).toBe(1);
  for (const handler of handlers) handler({ n: 1 });
  expect(calls).toEqual(['c:1']);
});

it('usePeerState subscribes exactly once under StrictMode', () => {
  const listeners = new Set<StateListener>();
  const peer = {
    state: 'connected' as PeerStatus,
    onStateChange(listener: StateListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  const { rerender, unmount } = renderHook(() => usePeerState(peer), {
    wrapper: strict
  });
  rerender();
  rerender();
  expect(listeners.size).toBe(1);
  unmount();
  expect(listeners.size).toBe(0);
});

it('useIwpc reads inline options once: one instance across renders', () => {
  const seen = new Set<Iwpc | null>();
  const { rerender } = renderHook(
    () => {
      const iwpc = useIwpc({
        serve: implement(defineContract({}), {}),
        timeout: 1_000
      });
      seen.add(iwpc);
      return iwpc;
    },
    { wrapper: strict }
  );
  rerender();
  rerender();
  seen.delete(null);
  expect(seen.size).toBe(1);
});

it('useParent with fully inline options settles under StrictMode', async () => {
  let renders = 0;
  const { unmount } = renderHook(
    () => {
      renders++;
      const iwpc = useIwpc();
      return useParent(iwpc, {
        remote: defineContract({ hello: { result: v.literal('hi') } }),
        heartbeat: { interval: 1_000, timeout: 3_000 },
        handshakeTimeout: 5_000
      });
    },
    { wrapper: strict }
  );
  const started = Date.now();
  while (Date.now() - started < 200) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const total = renders;
  unmount();
  expect(total).toBeLessThan(15);
}, 5000);

// An inline `remote` contract (or any option object recreated per render) must
// not re-run the effect: `options` is read once per `iwpc`.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/41
it('useParent with an inline remote contract settles', async () => {
  let renders = 0;
  const { unmount } = renderHook(() => {
    renders++;
    const iwpc = useIwpc();
    return useParent(iwpc, {
      remote: defineContract({ hello: { result: v.literal('hi') } })
    });
  });
  // happy-dom: no parent, so parent() rejects at once. Give it 300 ms of
  // wall time (no act/waitFor: they would never see the tree settle).
  const started = Date.now();
  while (Date.now() - started < 300) {
    await new Promise((r) => setTimeout(r, 10));
  }
  const total = renders;
  unmount();
  expect(total).toBeLessThan(10);
}, 5000);
