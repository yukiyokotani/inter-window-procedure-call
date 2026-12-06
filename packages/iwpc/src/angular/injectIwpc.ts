import {
  DestroyRef,
  afterNextRender,
  inject,
  signal,
  untracked
} from '@angular/core';
import type { Signal } from '@angular/core';

import { createHostIwpc } from '../binding';
import type { HostIwpcOptions } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc } from '../iwpc';

export type InjectIwpcOptions<
  S extends ContractDefinition = ContractDefinition
> = HostIwpcOptions<S>;

/**
 * This window's `Iwpc`, owned by the current injection context: created
 * after the next render (`afterNextRender`, which does not run on the
 * server), disposed when the context's `DestroyRef` fires. The signal is
 * `null` until then and on the server; pass it on to `injectParent` /
 * `injectBus`, which wait for it, or read it where the instance is used.
 *
 * On the server nothing is created, whatever `host` is (no binding does).
 *
 * The options are read once, when the instance is created. Use one per
 * window: call it in a root-provided service, or in the root component.
 *
 * ```ts
 * readonly iwpc = injectIwpc({ serve: implement(childApi, handlers) });
 * readonly parent = injectParent(this.iwpc, { remote: parentApi });
 * ```
 */
export function injectIwpc<S extends ContractDefinition = ContractDefinition>(
  options: InjectIwpcOptions<S> = {}
): Signal<Iwpc | null> {
  const iwpc = signal<Iwpc | null>(null);
  let destroyed = false;
  inject(DestroyRef).onDestroy(() => {
    destroyed = true;
    const current = untracked(iwpc);
    iwpc.set(null);
    current?.dispose();
  });
  afterNextRender(() => {
    if (!destroyed) iwpc.set(createHostIwpc(options));
  });
  return iwpc.asReadonly();
}
