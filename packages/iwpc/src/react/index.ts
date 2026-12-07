/**
 * `@silurus/iwpc/react`: hooks for the v1 API (React 18 and 19, StrictMode
 * safe, SSR safe). `react` is an optional peer dependency of the package;
 * only this entry point imports it.
 */
export { useIwpc } from './useIwpc';
export type { UseIwpcOptions } from './useIwpc';
export { useParent } from './useParent';
export type { ParentConnection } from './useParent';
export { usePeerState } from './usePeerState';
export { useBus, useBusListener } from './useBus';
export { useChildren, useCloseGuard, useWindowTree } from './useTree';
export type { WindowTreeOptions } from '../binding';
