/**
 * `@silurus/iwpc/svelte`: stores for Svelte 4 and 5 (the store contract;
 * `$store` works in runes mode too). `svelte` is an optional peer
 * dependency of the package; only this entry point imports it, and only
 * `svelte/store`.
 *
 * A store holds its resource while it has a subscriber. `$store` in a
 * component subscribes for the life of the component.
 */
export { iwpcStore } from './iwpcStore';
export type { IwpcStoreOptions } from './iwpcStore';
export { parentStore } from './parentStore';
export { peerStateStore } from './peerStateStore';
export { busStore, onBus } from './busStore';
export type { MaybeReadable } from './source';
export type { ParentConnection } from '../binding';
export { childrenStore, closeGuardStore, windowTreeStore } from './treeStores';
export type { WindowTreeOptions } from '../binding';
