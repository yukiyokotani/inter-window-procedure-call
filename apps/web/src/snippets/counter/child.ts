import {
  createIwpc,
  implement,
  type Peer,
  type PeerStatus
} from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

// What the page shows. Any UI can implement it: DOM calls, a store, a framework.
export type ChildView = {
  count: (value: number) => void;
  parent: (state: PeerStatus) => void;
};

export function startChild(view: ChildView) {
  let count = 0;
  let parent: Peer<typeof parentApi> | undefined;

  const add = (by: number): number => {
    count = Math.max(0, count + by);
    view.count(count);
    return count;
  };

  const iwpc = createIwpc(window, {
    serve: implement(childApi, {
      increment: () => void add(1),
      // `by` is already validated here: a positive integer.
      add: ({ by }) => add(by)
    })
  });

  // Finds the opener, the parent frame or the noopener channel by itself.
  iwpc.parent({ remote: parentApi }).then(
    (peer) => {
      parent = peer;
      peer.onStateChange(view.parent);
      view.parent(peer.state);
    },
    () => view.parent('closed') // no parent answered, or dispose() came first
  );

  return {
    incrementParent: () => parent?.notify.increment(),
    // Says goodbye to the parent and closes the connection.
    dispose: () => iwpc.dispose()
  };
}
