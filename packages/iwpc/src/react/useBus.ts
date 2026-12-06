'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

import { openBus } from '../binding';
import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';
import { createResourceHolder, getNull } from './lifecycle';

/**
 * Opens the named bus (`iwpc.bus(name, contract)`) while the component is
 * mounted and closes it afterwards. `null` until `iwpc` is available (and on
 * the server).
 *
 * The bus is keyed on `iwpc` and `name` only. `contract` is read when the
 * bus is opened, so an inline `defineContract(...)` is fine (a later,
 * different object is ignored until the bus is reopened). When `name`
 * changes, the previous bus stays in place until the new one is open.
 */
export function useBus<C extends BusContract>(
  iwpc: Iwpc | null,
  name: string,
  contract: C
): Bus<C> | null {
  const [holder] = useState(() =>
    createResourceHolder<Bus<C>>((bus) => bus.close())
  );
  const latestContract = useRef(contract);
  useEffect(() => {
    latestContract.current = contract;
  });
  useEffect(() => {
    holder.replace(
      iwpc === null ? null : openBus(iwpc, name, latestContract.current)
    );
  }, [holder, iwpc, name]);
  // Closes the bus on unmount (and on StrictMode's simulated unmount, after
  // which the effect above opens a fresh one).
  useEffect(() => () => holder.replace(null), [holder]);
  return useSyncExternalStore(holder.subscribe, holder.getSnapshot, getNull);
}

/**
 * Subscribes `listener` to one notification of a bus while the component is
 * mounted. The latest `listener` is always the one called, so it may close
 * over render state (an inline arrow function is fine) without
 * re-subscribing.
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
