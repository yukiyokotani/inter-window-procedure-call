/**
 * `@silurus/iwpc/vue`: composables for Vue 3.3 and later. `vue` is an
 * optional peer dependency of the package; only this entry point imports it.
 *
 * Call them synchronously in `setup` (or inside `effectScope().run`): they
 * end with the scope they were called in.
 */
export { useIwpc } from './useIwpc';
export type { UseIwpcOptions } from './useIwpc';
export { useParent } from './useParent';
export type { UseParentReturn } from './useParent';
export { usePeerState } from './usePeerState';
export { useBus, useBusListener } from './useBus';
export type { ParentConnection } from '../binding';
export { useChildren, useCloseGuard, useWindowTree } from './useTree';
export type { WindowTreeOptions } from '../binding';
