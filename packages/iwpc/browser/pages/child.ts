import { createIwpc, implement } from '../../src';
import type { Peer } from '../../src';
import { childApi, parentApi } from './contracts';

/** What the Playwright specs drive in the child page (`window.t`). */
export interface ChildTest {
  loadId: string;
  /** How many `hang` handlers saw their signal abort. */
  aborted: number;
  states: string[];
  parent: Promise<Peer<typeof parentApi>>;
  add(a: number, b: number): Promise<number>;
}

const loadId = crypto.randomUUID();
const parentOrigin = new URLSearchParams(location.search).get('parentOrigin');

const iwpc = createIwpc(window, {
  serve: implement(childApi, {
    echo: ({ s }) => s,
    hang: (_params, ctx) =>
      new Promise<number>((_, reject) => {
        ctx.signal.addEventListener('abort', () => {
          t.aborted += 1;
          reject(ctx.signal.reason);
        });
      }),
    load: () => loadId
  }),
  handshakeTimeout: 4_000
});

const parent = iwpc.parent(
  parentOrigin === null
    ? { remote: parentApi }
    : { remote: parentApi, origin: parentOrigin }
);

const t: ChildTest = {
  loadId,
  aborted: 0,
  states: [],
  parent,
  add: async (a, b) => (await parent).call.add({ a, b })
};
// A refused child (the cross-origin test) fails its own handshake a moment
// after the parent gives up; that is expected, not an uncaught error.
void parent.then(
  (peer) => {
    peer.onStateChange((state) => t.states.push(state));
    document.body.dataset['state'] = 'connected';
  },
  () => {
    document.body.dataset['state'] = 'failed';
  }
);

(window as unknown as { t: ChildTest }).t = t;
