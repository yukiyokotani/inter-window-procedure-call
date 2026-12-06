import type { Bus, BusContract } from '../bus';
import { IwpcDisposedError } from '../errors';
import type { Iwpc } from '../iwpc';

/**
 * `iwpc.bus(name, contract)` for a binding: `null` when the instance was
 * disposed, where `iwpc.bus()` throws `IwpcDisposedError`. A binding opens
 * its bus from an effect or a watcher, which can run after the instance was
 * disposed (a `name` that changes then, a teardown in another order); there
 * is no caller to catch the error, and no bus to give.
 */
export function openBus<C extends BusContract>(
  iwpc: Pick<Iwpc, 'bus'>,
  name: string,
  contract: C
): Bus<C> | null {
  try {
    return iwpc.bus(name, contract);
  } catch (error) {
    if (error instanceof IwpcDisposedError) return null;
    throw error;
  }
}
