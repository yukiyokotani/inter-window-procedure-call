import type { Accessor } from 'solid-js';

import { createHostIwpc } from '../binding';
import type { HostIwpcOptions } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc } from '../iwpc';
import { createValue, watch } from './source';

export type WindowIwpcOptions<
  S extends ContractDefinition = ContractDefinition
> = HostIwpcOptions<S>;

/**
 * This window's `Iwpc`, owned by the current owner: created in an effect
 * (after the component is mounted), disposed when the owner is. The accessor
 * returns `null` until then and on the server; pass it on to `createParent`
 * / `createBus`, which wait for it, or read it where the instance is used.
 *
 * The options are read once, when the instance is created. Use one per
 * window: call it in the root component and share the accessor through
 * context.
 *
 * It is not named `createIwpc` because that is the core function
 * (`createIwpc(window, options)`), which this calls.
 *
 * ```ts
 * const iwpc = createWindowIwpc({ serve: implement(childApi, handlers) });
 * const { peer, state } = createParent(iwpc, { remote: parentApi });
 * ```
 */
export function createWindowIwpc<
  S extends ContractDefinition = ContractDefinition
>(options: WindowIwpcOptions<S> = {}): Accessor<Iwpc | null> {
  const [iwpc, setIwpc] = createValue<Iwpc | null>(null);
  watch(
    () => undefined,
    () => {
      const instance = createHostIwpc(options);
      setIwpc(instance);
      // The accessor is not reset: a disposed owner has no readers left.
      return () => instance.dispose();
    }
  );
  return iwpc;
}
