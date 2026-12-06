/**
 * What every framework binding (`@silurus/iwpc/vue`, `/solid`, `/svelte`,
 * `/angular`) is built from. Internal: not an entry point, and it imports no
 * framework. A binding turns a `Source` into its own reactive value (a ref,
 * an accessor, a store, a signal) and ties `subscribe` to its own teardown.
 */
export type { Source } from './source';
export { constantSource } from './source';
export { openBus } from './bus';
export { createHostIwpc } from './host';
export type { HostIwpcOptions } from './host';
export { peerStateSource } from './peer-state';
export type { ObservablePeer } from './peer-state';
export { CONNECTING, parentSource } from './parent';
export type { ParentConnection } from './parent';
export { childrenSource, closeGuardSource, windowTreeSource } from './tree';
export type {
  ChildrenHost,
  GuardHost,
  TreeHost,
  WindowTreeOptions
} from './tree';
