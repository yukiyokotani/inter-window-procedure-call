import { onScopeDispose, shallowRef, toValue, watch } from 'vue';
import type { MaybeRefOrGetter, ShallowRef } from 'vue';

import { openBus } from '../binding';
import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';

/**
 * Opens the named bus (`iwpc.bus(name, contract)`) once `iwpc` holds an
 * instance, and closes it when the scope ends. The ref holds `null` until
 * then (and on the server).
 *
 * `name` may be a ref or a getter: when it changes, the new bus is opened
 * before the previous one is closed, so the ref never goes back to `null`
 * in between. `contract` is read when a bus is opened.
 */
export function useBus<C extends BusContract>(
  iwpc: MaybeRefOrGetter<Iwpc | null | undefined>,
  name: MaybeRefOrGetter<string>,
  contract: C
): Readonly<ShallowRef<Bus<C> | null>> {
  const bus = shallowRef<Bus<C> | null>(null);
  const replace = (next: Bus<C> | null): void => {
    const previous = bus.value;
    bus.value = next;
    previous?.close();
  };
  watch(
    [() => toValue(iwpc), () => toValue(name)] as const,
    ([instance, busName]) => {
      replace(
        instance === null || instance === undefined
          ? null
          : openBus(instance, busName, contract)
      );
    },
    { immediate: true, flush: 'sync' }
  );
  onScopeDispose(() => replace(null));
  return bus;
}

/**
 * Subscribes `listener` to one notification of a bus while the scope lives
 * and `bus` holds a bus. `bus` may be a bus, a ref or a getter (the ref from
 * `useBus`, usually).
 */
export function useBusListener<
  C extends BusContract,
  M extends NotificationNames<C>
>(
  bus: MaybeRefOrGetter<Bus<C> | null | undefined>,
  method: M,
  listener: (params: ParamsOutput<C, M>) => void
): void {
  watch(
    () => toValue(bus),
    (current, _previous, onCleanup) => {
      if (current === null || current === undefined) return;
      onCleanup(current.on[method]((params) => listener(params)));
    },
    { immediate: true, flush: 'sync' }
  );
}
