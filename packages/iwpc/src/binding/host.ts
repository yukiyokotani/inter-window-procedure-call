import type { ContractDefinition } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc, IwpcOptions } from '../iwpc';

export interface HostIwpcOptions<
  S extends ContractDefinition = ContractDefinition
> extends IwpcOptions<S> {
  /** The window to serve from. Default: the global `window`. */
  readonly host?: Window | undefined;
}

/**
 * `createIwpc` for a binding: the window is an option. Reads the global
 * `window` only when it is called, so a binding that calls it after mount
 * can be imported and set up on a server.
 */
export function createHostIwpc<
  S extends ContractDefinition = ContractDefinition
>(options: HostIwpcOptions<S> = {}): Iwpc {
  const { host, ...iwpcOptions } = options;
  return createIwpc(host ?? window, iwpcOptions);
}
