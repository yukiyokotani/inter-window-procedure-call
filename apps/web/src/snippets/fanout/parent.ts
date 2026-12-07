import { createIwpc, type Peer, type PeerStatus } from '@silurus/iwpc';

import { childApi } from './contract';

// What the page shows: the state of every child, in the order they were opened.
export type ParentView = { children: (states: PeerStatus[]) => void };

export function startParent(view: ParentView, noopener: boolean) {
  const iwpc = createIwpc(window);
  const children: Peer<typeof childApi>[] = [];
  const show = () => view.children(children.map((child) => child.state));

  return {
    // Call it from a click: open() calls window.open().
    async openChild(): Promise<void> {
      const offset = children.length * 24;
      const child = await iwpc.open('./child/', {
        remote: childApi,
        // true: every child gets its own BroadcastChannel session.
        noopener,
        width: 480,
        height: 460,
        features: `top=${80 + offset},left=${720 + offset}`
      });
      children.push(child);
      child.onStateChange(show);
      show();
    },
    // One peer per child: fan out by notifying each of them. A notification
    // to a child that is not connected right now is dropped.
    broadcast(): void {
      for (const child of children) child.notify.increment();
    },
    dispose: () => iwpc.dispose()
  };
}
