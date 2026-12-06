import {
  createIwpc,
  implement,
  type Peer,
  type PeerStatus
} from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

// What the page shows. Any UI can implement it: DOM calls, a store, a framework.
export type ParentView = {
  count: (value: number) => void;
  child: (state: PeerStatus) => void;
};

export function startParent(view: ParentView, noopener: boolean) {
  let count = 0;
  let child: Peer<typeof childApi> | undefined;
  let unwatch = () => {};

  const add = (by: number): number => {
    count = Math.max(0, count + by);
    view.count(count);
    return count;
  };

  // One iwpc per window. `serve` is what the child may call.
  const iwpc = createIwpc(window, {
    serve: implement(parentApi, { increment: () => void add(1) })
  });

  return {
    add,
    // Call it from a click: open() calls window.open(). It resolves once the
    // child has connected.
    async openChild(): Promise<void> {
      child = await iwpc.open('./child/', {
        remote: childApi,
        // true: no window reference, so the session is a BroadcastChannel.
        noopener,
        width: 520,
        height: 540,
        features: 'top=80,left=720'
      });
      unwatch();
      unwatch = child.onStateChange(view.child); // 'connected', 'reconnecting', …
      view.child(child.state);
    },
    // A notification: no return value.
    incrementChild: () => child?.notify.increment(),
    // A call: resolves with the child's new count, rejects if the child
    // refuses `by`.
    addToChild: (by: number) => child?.call.add({ by }),
    // On teardown: says goodbye to the child and closes the connection.
    dispose: () => iwpc.dispose()
  };
}
