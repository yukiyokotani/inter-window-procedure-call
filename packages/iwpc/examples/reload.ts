import type { Peer } from '@silurus/iwpc';

import type { childApi } from './contract';

// The Peer object is the same across reloads of the other window.
export function watch(child: Peer<typeof childApi>): void {
  child.onStateChange((state, reason) => {
    // 'connecting' → 'connected' ⇄ 'reconnecting' → 'closed'
    console.log(state, reason);
  });
}
