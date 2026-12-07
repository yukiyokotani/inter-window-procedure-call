/**
 * `@silurus/iwpc/angular`: functions for an injection context, returning
 * signals. `@angular/core` is an optional peer dependency of the package;
 * only this entry point imports it.
 *
 * Call them where `inject()` works (a field initializer or constructor of a
 * component, directive or service, or `runInInjectionContext`): each ends
 * with the `DestroyRef` of that context. There are no decorators and no
 * templates in here, so the entry is ordinary ESM and needs no Angular
 * compiler.
 */
export { injectIwpc } from './injectIwpc';
export type { InjectIwpcOptions } from './injectIwpc';
export { injectParent } from './injectParent';
export type { ParentSignals } from './injectParent';
export { injectPeerState } from './injectPeerState';
export { injectBus, injectBusListener } from './injectBus';
export type { MaybeSignal } from './source';
export type { ParentConnection } from '../binding';
export {
  injectChildren,
  injectCloseGuard,
  injectWindowTree
} from './injectTree';
export type { WindowTreeOptions } from '../binding';
