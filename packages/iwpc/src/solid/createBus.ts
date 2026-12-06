import { onCleanup } from 'solid-js';
import type { Accessor } from 'solid-js';

import { openBus } from '../binding';
import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';
import { createValue, read, watch } from './source';
import type { MaybeAccessor } from './source';

/**
 * Opens the named bus (`iwpc.bus(name, contract)`) once `iwpc` returns an
 * instance, and closes it when the owner is disposed. The accessor returns
 * `null` until then (and on the server).
 *
 * `name` may be an accessor: when it changes, the new bus is opened before
 * the previous one is closed, so the accessor never goes back to `null` in
 * between. `contract` is read when a bus is opened.
 */
export function createBus<C extends BusContract>(
  iwpc: MaybeAccessor<Iwpc | null | undefined>,
  name: MaybeAccessor<string>,
  contract: C
): Accessor<Bus<C> | null> {
  const [bus, setBus] = createValue<Bus<C> | null>(null);
  /** The bus last opened; the accessor returns it once the write is committed. */
  let opened: Bus<C> | null = null;
  /** Buses that were replaced and are closed once the accessor has moved on. */
  const replaced: Bus<C>[] = [];
  const replace = (next: Bus<C> | null): void => {
    if (opened !== null) replaced.push(opened);
    opened = next;
    setBus(next);
  };
  watch(
    () => [read(iwpc), read(name)] as const,
    ([instance, busName]) => {
      replace(
        instance === null || instance === undefined
          ? null
          : openBus(instance, busName, contract)
      );
    }
  );
  // A replaced bus is closed here, not in `replace`: in Solid 2 a write made
  // in an effect is readable only after the flush, so until this effect
  // sees the new bus, other effects still read (and may use) the old one.
  watch(bus, (current) => {
    for (const old of replaced.splice(0)) {
      // Still what the accessor returns (a newer write is pending): later.
      if (old === current) replaced.push(old);
      else old.close();
    }
  });
  onCleanup(() => {
    for (const old of replaced.splice(0)) old.close();
    opened?.close();
    opened = null;
    setBus(null);
  });
  return bus;
}

/**
 * Subscribes `listener` to one notification of a bus while the owner lives
 * and `bus` returns a bus. `bus` may be a bus or an accessor of one (the
 * accessor from `createBus`, usually).
 */
export function createBusListener<
  C extends BusContract,
  M extends NotificationNames<C>
>(
  bus: MaybeAccessor<Bus<C> | null | undefined>,
  method: M,
  listener: (params: ParamsOutput<C, M>) => void
): void {
  watch(
    () => read(bus),
    (current) => {
      if (current === null || current === undefined) return;
      return current.on[method]((params) => listener(params));
    }
  );
}
