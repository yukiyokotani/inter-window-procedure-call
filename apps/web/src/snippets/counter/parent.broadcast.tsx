import { implement, type Peer } from '@silurus/iwpc';
import { useIwpc, usePeerState } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi, parentApi } from './contract';

export function Parent() {
  const [count, setCount] = useState(0);
  const [child, setChild] = useState<Peer<typeof childApi> | null>(null);
  const state = usePeerState(child); // 'connected', 'reconnecting', …

  // One iwpc per window; `serve` is what the child may call.
  const iwpc = useIwpc({
    serve: implement(parentApi, { increment: () => setCount((c) => c + 1) })
  });

  // Click handler: it opens the popup, and resolves once the child connected.
  const open = async () => {
    if (iwpc === null) return;
    setChild(
      await iwpc.open('./child/', {
        remote: childApi,
        noopener: true, // no window reference: BroadcastChannel session
        width: 520,
        height: 540
      })
    );
  };

  return (
    <>
      <p>
        Count {count}, child {state ?? 'not open'}
      </p>
      <button onClick={open}>Open child</button>
      <button
        disabled={state !== 'connected'}
        onClick={() => child?.notify.increment()}
      >
        Increment child
      </button>
    </>
  );
}
