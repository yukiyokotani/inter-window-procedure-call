import { getCurrentInstance, onMounted, onScopeDispose, shallowRef } from 'vue';
import type { ShallowRef } from 'vue';

import { createHostIwpc } from '../binding';
import type { HostIwpcOptions } from '../binding';
import type { ContractDefinition } from '../contract';
import type { Iwpc } from '../iwpc';
import { isServer } from './source';

export type UseIwpcOptions<S extends ContractDefinition = ContractDefinition> =
  HostIwpcOptions<S>;

/**
 * This component's `Iwpc`: created when the component is mounted, disposed
 * when its scope ends (the component unmounts). The ref holds `null` until
 * then and on the server, so server and client render the same first
 * output; gate whatever needs the instance on `iwpc.value !== null`, or pass
 * the ref on to `useParent` / `useBus`, which wait for it.
 *
 * The options are read once, when the instance is created. Use one `useIwpc`
 * per window: call it in the root component and share the ref with
 * `provide` / `inject`.
 *
 * Outside a component (in an `effectScope`) there is no mount to wait for:
 * the instance is created at once, and disposed when the scope stops. With
 * no global `window` (a server) nothing is created, whatever `host` is.
 *
 * ```ts
 * const iwpc = useIwpc({ serve: implement(childApi, handlers) });
 * const { peer, state } = useParent(iwpc, { remote: parentApi });
 * ```
 */
export function useIwpc<S extends ContractDefinition = ContractDefinition>(
  options: UseIwpcOptions<S> = {}
): Readonly<ShallowRef<Iwpc | null>> {
  const iwpc = shallowRef<Iwpc | null>(null);
  let ended = false;
  const create = (): void => {
    if (!ended) iwpc.value = createHostIwpc(options);
  };
  // `onMounted` does not run on the server.
  if (getCurrentInstance() !== null) onMounted(create);
  else if (!isServer()) create();
  onScopeDispose(() => {
    ended = true;
    const current = iwpc.value;
    iwpc.value = null;
    current?.dispose();
  });
  return iwpc;
}
