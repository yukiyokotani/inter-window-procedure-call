import { readable } from 'svelte/store';
import type { Readable } from 'svelte/store';

import { openBus } from '../binding';
import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';
import { follow } from './source';
import type { MaybeReadable } from './source';

/**
 * A store of the named bus (`iwpc.bus(name, contract)`). While it has a
 * subscriber it holds a subscription to `iwpc` (keeping that instance alive)
 * and, once there is an instance, an open bus; the bus is closed when the
 * last subscriber leaves. The value is `null` without an instance (and on
 * the server).
 *
 * `name` may be a store: when it changes, the new bus is opened before the
 * previous one is closed, so the value never goes back to `null` in
 * between. `contract` is read when a bus is opened.
 */
export function busStore<C extends BusContract>(
  iwpc: MaybeReadable<Iwpc | null | undefined>,
  name: MaybeReadable<string>,
  contract: C
): Readable<Bus<C> | null> {
  return readable<Bus<C> | null>(null, (set) => {
    let current: Bus<C> | null = null;
    let instance: Iwpc | null | undefined;
    let busName: string | undefined;
    const replace = (next: Bus<C> | null): void => {
      const previous = current;
      current = next;
      set(next);
      previous?.close();
    };
    const open = (): void => {
      replace(
        instance === null || instance === undefined || busName === undefined
          ? null
          : openBus(instance, busName, contract)
      );
    };
    const offName = follow(name, (value) => {
      busName = value;
      // Before the first `iwpc` value there is nothing to open.
      if (instance !== undefined) open();
    });
    const offIwpc = follow(iwpc, (value) => {
      instance = value ?? null;
      open();
    });
    return () => {
      offIwpc();
      offName();
      replace(null);
    };
  });
}

/**
 * Subscribes `listener` to one notification of a bus; returns a function
 * that stops it. `bus` may be a bus or a store of one (from `busStore`,
 * usually): the store is subscribed to until the returned function is
 * called, which keeps its bus open.
 *
 * In a component: `onMount(() => onBus(bus, 'themeChanged', listener))`.
 */
export function onBus<C extends BusContract, M extends NotificationNames<C>>(
  bus: MaybeReadable<Bus<C> | null | undefined>,
  method: M,
  listener: (params: ParamsOutput<C, M>) => void
): () => void {
  let off: (() => void) | undefined;
  const offBus = follow(bus, (current) => {
    off?.();
    off =
      current === null || current === undefined
        ? undefined
        : current.on[method]((params) => listener(params));
  });
  return () => {
    offBus();
    off?.();
    off = undefined;
  };
}
