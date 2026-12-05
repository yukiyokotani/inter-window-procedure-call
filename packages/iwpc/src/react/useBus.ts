'use client';

import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';

import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';
import { createLifecycleStore, getNull } from './lifecycle';

/**
 * Opens the named bus (`iwpc.bus(name, contract)`) while the component is
 * mounted and closes it afterwards. `null` until `iwpc` is available (and on
 * the server). `name` and `contract` should be stable (module constants).
 */
export function useBus<C extends BusContract>(
  iwpc: Iwpc | null,
  name: string,
  contract: C
): Bus<C> | null {
  const store = useMemo(
    () =>
      iwpc === null
        ? null
        : createLifecycleStore<Bus<C>>(
            () => iwpc.bus(name, contract),
            (bus) => bus.close()
          ),
    [iwpc, name, contract]
  );
  return useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? getNull,
    getNull
  );
}

const noopSubscribe = (): (() => void) => () => {};

/**
 * Subscribes `listener` to one notification of a bus while the component is
 * mounted. The latest `listener` is always the one called, so it may close
 * over render state without re-subscribing.
 */
export function useBusListener<
  C extends BusContract,
  M extends NotificationNames<C>
>(
  bus: Bus<C> | null,
  method: M,
  listener: (params: ParamsOutput<C, M>) => void
): void {
  const latest = useRef(listener);
  useEffect(() => {
    latest.current = listener;
  });
  useEffect(() => {
    if (bus === null) return;
    return bus.on[method]((params) => latest.current(params));
  }, [bus, method]);
}
