import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  createBus,
  createBusListener,
  createPeerState,
  createWindowIwpc
} from '@silurus/iwpc/solid';
import { createSignal } from 'solid-js';
import * as v from 'valibot';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function createParentPage() {
  const iwpc = createWindowIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a signal.
  const [child, setChild] = createSignal<Peer<typeof childApi> | null>(null);
  const childState = createPeerState(child); // undefined until there is a peer
  const open = async () => {
    const peer = await iwpc()?.open('/child/', { remote: childApi });
    if (peer !== undefined) setChild(() => peer);
  };

  // A bus shared by every same-origin window that opens 'app-events'.
  const [theme, setTheme] = createSignal<'light' | 'dark'>('light');
  const bus = createBus(iwpc, 'app-events', events);
  createBusListener(bus, 'themeChanged', (params) => setTheme(params.theme));
  const goDark = () => bus()?.emit.themeChanged({ theme: 'dark' });

  return { childState, open, theme, goDark };
}
