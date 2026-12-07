import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import * as v from 'valibot';
import { afterEach, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import { createIwpc } from '../iwpc';
import { useIwpc, useParent } from '../react';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() }
});
const parentApi = defineContract({
  hello: { result: v.literal('hi') }
});
const strict = ({ children }: { children: ReactNode }) => (
  <StrictMode>{children}</StrictMode>
);

function childHost(connectionId: string): Window {
  return {
    location: new URL(`https://app.test/child/?__iwpc=${connectionId}`),
    addEventListener() {},
    removeEventListener() {}
  } as unknown as Window;
}

function openNoopenerParent() {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  const parentIwpc = createIwpc(window, {
    serve: implement(parentApi, { hello: () => 'hi' as const })
  });
  const childPeer = parentIwpc.open(`${window.location.origin}/child/`, {
    remote: childApi,
    noopener: true,
    handshakeTimeout: 5000
  });
  childPeer.catch(() => {});
  const url = new URL(String(opened.mock.calls[0]?.[0]));
  return {
    parentIwpc,
    connectionId: url.searchParams.get('__iwpc') as string
  };
}

// REDTEAM: once the first `iwpc.parent()` attempt fails (wrong `channel`,
// handshake timeout because the parent was slow, ...), useParent can never
// recover for that iwpc: the effect does re-run when the options change,
// but `parent()` returns its cached rejected promise, so `error` stays set
// and the corrected options are silently ignored. Remounting the component
// that calls useParent does not help either; only remounting the useIwpc
// owner does. Expected: changed options (or a remount) retry the handshake,
// or useParent exposes a retry.
// https://github.com/yukiyokotani/inter-window-procedure-call/issues/26
// Fixed (#26): `parent()` connects anew once its handshake failed.
it('useParent recovers when its options are corrected after a failure', async () => {
  const { parentIwpc, connectionId } = openNoopenerParent();
  const host = childHost(connectionId);
  const { result, rerender } = renderHook(
    ({ channel }: { channel: string }) => {
      const iwpc = useIwpc({ host });
      return useParent(iwpc, {
        remote: parentApi,
        channel,
        handshakeTimeout: 200
      });
    },
    { wrapper: strict, initialProps: { channel: 'wrong' } }
  );
  await waitFor(() => expect(result.current.error).not.toBeNull(), {
    timeout: 2000
  });
  // The parent is still waiting on channel 'iwpc'; fix the option.
  rerender({ channel: 'iwpc' });
  try {
    await waitFor(() => expect(result.current.state).toBe('connected'), {
      timeout: 1500
    });
  } finally {
    parentIwpc.dispose();
  }
});

// Held-up check: no unhandled rejections from useParent across StrictMode,
// a failed handshake, and unmounting while the handshake is pending.
it('useParent leaves no unhandled rejections', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  try {
    // 1: failing handshake (no parent at all) under StrictMode.
    const a = renderHook(() => useParent(useIwpc(), { remote: parentApi }), {
      wrapper: strict
    });
    await waitFor(() => expect(a.result.current.error).not.toBeNull());
    a.unmount();
    // 2: unmount while the handshake is pending.
    const host = childHost('nobody-listens');
    const b = renderHook(
      () =>
        useParent(useIwpc({ host }), {
          remote: parentApi,
          handshakeTimeout: 5000
        }),
      { wrapper: strict }
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    b.unmount();
    await new Promise((r) => setTimeout(r, 100));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
  expect(unhandled).toEqual([]);
});
