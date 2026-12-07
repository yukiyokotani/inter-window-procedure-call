/**
 * `@silurus/iwpc/solid`: primitives for Solid 1.9 and 2. `solid-js` is an
 * optional peer dependency of the package; only this entry point imports it.
 *
 * Call them in a component body or under `createRoot`: each ends with the
 * owner it was created under.
 */
export { createWindowIwpc } from './createWindowIwpc';
export type { WindowIwpcOptions } from './createWindowIwpc';
export { createParent } from './createParent';
export type { ParentAccessors } from './createParent';
export { createPeerState } from './createPeerState';
export { createBus, createBusListener } from './createBus';
export type { MaybeAccessor } from './source';
export type { ParentConnection } from '../binding';
export {
  createChildren,
  createCloseGuard,
  createWindowTree
} from './createTree';
export type { WindowTreeOptions } from '../binding';
