import type { Peer } from '@silurus/iwpc';
import { useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi } from './contract';

export function Parent() {
  const iwpc = useIwpc();
  const [children, setChildren] = useState<Peer<typeof childApi>[]>([]);

  const openChild = async () => {
    const child = await iwpc?.open('./child/', {
      remote: childApi,
      noopener: true, // BroadcastChannel session per child
      width: 480,
      height: 460
    });
    if (child !== undefined) setChildren((all) => [...all, child]);
  };

  // A peer per child: fan out by notifying each of them.
  const broadcast = () => {
    for (const child of children) child.notify.increment();
  };

  return (
    <>
      <button onClick={openChild}>Open another child</button>
      <button onClick={broadcast}>Broadcast +1 to {children.length}</button>
    </>
  );
}
