import { act, cleanup, render, renderHook } from '@testing-library/react';
import { StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import * as v from 'valibot';
import { afterEach, expect, it, vi } from 'vitest';

import { defineContract } from '../contract';
import { useBus, useBusListener, useIwpc, useParent } from '../react';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const events = defineContract({
  tick: { params: v.object({ n: v.number() }) }
});
const parentApi = defineContract({ hello: { result: v.literal('hi') } });

function trackChannels() {
  const Real = globalThis.BroadcastChannel;
  let open = 0;
  class Tracked extends Real {
    #closed = false;
    constructor(name: string) {
      super(name);
      open++;
    }
    override close() {
      if (!this.#closed) {
        this.#closed = true;
        open--;
      }
      super.close();
    }
  }
  vi.stubGlobal('BroadcastChannel', Tracked);
  return {
    get open() {
      return open;
    }
  };
}

// Held-up check: fast mount/unmount under StrictMode closes every channel.
it('fast mount/unmount leaks no BroadcastChannel', async () => {
  const channels = trackChannels();
  function C() {
    const iwpc = useIwpc();
    const bus = useBus(iwpc, 'lc', events);
    useBusListener(bus, 'tick', () => {});
    return null;
  }
  for (let i = 0; i < 20; i++) {
    const { unmount } = render(
      <StrictMode>
        <C />
      </StrictMode>
    );
    if (i % 2 === 0) {
      await act(async () => {});
      expect(channels.open).toBeGreaterThan(0);
    }
    unmount();
  }
  expect(channels.open).toBe(0);
  vi.unstubAllGlobals();
});

// Held-up check: hydrating server markup produces no mismatch / errors.
it('hydrates without errors', async () => {
  function App() {
    const iwpc = useIwpc();
    const { state } = useParent(iwpc, { remote: parentApi });
    const bus = useBus(iwpc, 'hyd', events);
    return (
      <p>
        {state}
        {bus === null ? '' : '!'}
      </p>
    );
  }
  const html = renderToString(
    <StrictMode>
      <App />
    </StrictMode>
  );
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.append(el);
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  let root: ReturnType<typeof hydrateRoot> | undefined;
  await act(async () => {
    root = hydrateRoot(
      el,
      <StrictMode>
        <App />
      </StrictMode>,
      {
        onRecoverableError: (e) => errors(e)
      }
    );
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  expect(errors).not.toHaveBeenCalled();
  root?.unmount();
  el.remove();
});

// Held-up check: useIwpc's instance stays the same object across re-renders.
it('useIwpc is stable across re-renders and swapping options is ignored', async () => {
  const { result, rerender } = renderHook(
    ({ t }: { t: number }) => useIwpc({ timeout: t }),
    { initialProps: { t: 1 }, wrapper: StrictMode }
  );
  await act(async () => {});
  const first = result.current;
  expect(first).not.toBeNull();
  rerender({ t: 2 });
  rerender({ t: 3 });
  expect(result.current).toBe(first);
});
