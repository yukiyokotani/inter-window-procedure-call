import type { Peer } from '@silurus/iwpc';
import { useIwpc, usePeerState } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi } from './contract';

export function Parent() {
  const iwpc = useIwpc();
  const [child, setChild] = useState<Peer<typeof childApi> | null>(null);
  const state = usePeerState(child); // undefined until there is a peer

  const open = async () => {
    if (iwpc !== null) {
      setChild(await iwpc.open('/child/', { remote: childApi }));
    }
  };

  return (
    <button onClick={open}>
      {state === undefined ? 'Open child' : `Child ${state}`}
    </button>
  );
}
