'use client';

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import { childrenSource, windowTreeSource } from '../binding';
import type { Source, WindowTreeOptions } from '../binding';
import type { Iwpc } from '../iwpc';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';

const NONE: readonly ChildInfo[] = Object.freeze([]);
const noopSubscribe = (): (() => void) => () => {};

function useSource<T>(source: Source<T> | null, fallback: T): T {
  return useSyncExternalStore(
    source?.subscribe ?? noopSubscribe,
    () => (source === null ? fallback : source.get()),
    () => fallback
  );
}

/**
 * This window's connected children (`iwpc.children`), re-rendering when one
 * joins or leaves. `[]` while `iwpc` is `null` and on the server.
 */
export function useChildren(
  iwpc: Pick<Iwpc, 'children' | 'onChildrenChange'> | null | undefined
): readonly ChildInfo[] {
  const source = useMemo(
    () => (iwpc === null || iwpc === undefined ? null : childrenSource(iwpc)),
    [iwpc]
  );
  return useSource(source, NONE);
}

/**
 * The window tree below this window (`iwpc.tree()`): `undefined` until the
 * first answer, then asked again when this window's children change and
 * every `interval` ms if given.
 */
export function useWindowTree(
  iwpc: Pick<Iwpc, 'tree' | 'onChildrenChange'> | null | undefined,
  options: WindowTreeOptions = {}
): WindowNode | undefined {
  const { interval, timeout } = options;
  const source = useMemo(
    () =>
      iwpc === null || iwpc === undefined
        ? null
        : windowTreeSource(iwpc, { interval, timeout }),
    [iwpc, interval, timeout]
  );
  return useSource(source, undefined);
}

/**
 * Refuses close requests while `guard` says so, for as long as the
 * component is mounted (`iwpc.addCloseGuard`). The latest `guard` is the
 * one asked, so it may read this render's state:
 *
 * ```tsx
 * useCloseGuard(iwpc, () => !dirty || confirm('Discard your changes?'));
 * ```
 */
export function useCloseGuard(
  iwpc: Pick<Iwpc, 'addCloseGuard'> | null | undefined,
  guard: CloseGuard
): void {
  const latest = useRef(guard);
  useEffect(() => {
    latest.current = guard;
  });
  useEffect(() => {
    if (iwpc === null || iwpc === undefined) return;
    return iwpc.addCloseGuard((request) => latest.current(request));
  }, [iwpc]);
}
