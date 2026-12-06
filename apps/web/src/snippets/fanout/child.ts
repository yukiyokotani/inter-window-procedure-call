import { createIwpc, implement, type PeerStatus } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

// What the page shows. Any UI can implement it: DOM calls, a store, a framework.
export type ChildView = {
  count: (value: number) => void;
  parent: (state: PeerStatus) => void;
};

export function startChild(view: ChildView) {
  let count = 0;

  const iwpc = createIwpc(window, {
    // Every child serves the same handler.
    serve: implement(childApi, { increment: () => view.count(++count) })
  });

  // Finds the opener or the noopener channel by itself.
  iwpc.parent({ remote: parentApi }).then(
    (parent) => {
      parent.onStateChange(view.parent);
      view.parent(parent.state);
    },
    () => view.parent('closed') // no parent answered, or dispose() came first
  );

  return { dispose: () => iwpc.dispose() };
}
