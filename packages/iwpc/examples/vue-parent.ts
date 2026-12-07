import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  useBus,
  useBusListener,
  useIwpc,
  usePeerState
} from '@silurus/iwpc/vue';
import * as v from 'valibot';
import { ref, shallowRef } from 'vue';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function useParentPage() {
  const iwpc = useIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a ref. A peer has private state: use `shallowRef`, not `ref`.
  const child = shallowRef<Peer<typeof childApi> | null>(null);
  const childState = usePeerState(child); // undefined until there is a peer
  const open = async () => {
    if (iwpc.value !== null) {
      child.value = await iwpc.value.open('/child/', { remote: childApi });
    }
  };

  // A bus shared by every same-origin window that opens 'app-events'.
  const theme = ref<'light' | 'dark'>('light');
  const bus = useBus(iwpc, 'app-events', events);
  useBusListener(bus, 'themeChanged', (params) => {
    theme.value = params.theme;
  });
  const goDark = () => bus.value?.emit.themeChanged({ theme: 'dark' });

  return { childState, open, theme, goDark };
}
