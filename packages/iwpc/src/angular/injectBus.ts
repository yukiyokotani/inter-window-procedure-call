import { DestroyRef, effect, inject, signal, untracked } from '@angular/core';
import type { Signal } from '@angular/core';

import { openBus } from '../binding';
import type { Bus, BusContract } from '../bus';
import type { NotificationNames, ParamsOutput } from '../contract';
import type { Iwpc } from '../iwpc';
import { injectIsBrowser, read } from './source';
import type { MaybeSignal } from './source';

/**
 * Opens the named bus (`iwpc.bus(name, contract)`) once `iwpc` returns an
 * instance, and closes it when the injection context is destroyed. The
 * signal is `null` until then (and on the server).
 *
 * The bus is opened in an effect, so the signal follows `iwpc` and `name`
 * after the next change detection, not at once. `name` may be a signal:
 * when it changes, the new bus is opened before the previous one is closed,
 * so the signal never goes back to `null` in between. `contract` is read
 * when a bus is opened.
 */
export function injectBus<C extends BusContract>(
  iwpc: MaybeSignal<Iwpc | null | undefined>,
  name: MaybeSignal<string>,
  contract: C
): Signal<Bus<C> | null> {
  const bus = signal<Bus<C> | null>(null);
  if (!injectIsBrowser()) return bus.asReadonly();
  const replace = (next: Bus<C> | null): void => {
    const previous = untracked(bus);
    bus.set(next);
    previous?.close();
  };
  effect(() => {
    const instance = read(iwpc);
    const busName = read(name);
    untracked(() => {
      replace(
        instance === null || instance === undefined
          ? null
          : openBus(instance, busName, contract)
      );
    });
  });
  inject(DestroyRef).onDestroy(() => replace(null));
  return bus.asReadonly();
}

/**
 * Subscribes `listener` to one notification of a bus while the injection
 * context lives and `bus` returns a bus. `bus` may be a bus or a signal of
 * one (the signal from `injectBus`, usually).
 */
export function injectBusListener<
  C extends BusContract,
  M extends NotificationNames<C>
>(
  bus: MaybeSignal<Bus<C> | null | undefined>,
  method: M,
  listener: (params: ParamsOutput<C, M>) => void
): void {
  if (!injectIsBrowser()) return;
  effect((onCleanup) => {
    const current = read(bus);
    if (current === null || current === undefined) return;
    onCleanup(current.on[method]((params) => listener(params)));
  });
}
