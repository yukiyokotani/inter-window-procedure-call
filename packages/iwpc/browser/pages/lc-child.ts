import { createIwpc, implement } from '../../src';
import type { Peer } from '../../src';
import { childApi, parentApi } from './contracts';

/**
 * Child page of `lifecycle.spec.ts` (`window.t`). `?parentOrigin=` is
 * passed to `parent()`; a sandboxed frame must name it, and without it
 * `parent()` rejects (`error`).
 */
export interface LifecycleChild {
  readonly loadId: string;
  readonly shows: boolean[];
  states: string[];
  /** The name of the error `parent()` rejected with, if any. */
  error: string | null;
  add(a: number, b: number): Promise<number>;
}

const loadId = crypto.randomUUID();
const parentOrigin = new URLSearchParams(location.search).get('parentOrigin');

const iwpc = createIwpc(window, {
  serve: implement(childApi, {
    echo: ({ s }) => s,
    hang: (_params, ctx) =>
      new Promise<number>((_, reject) => {
        ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason));
      }),
    load: () => loadId
  }),
  handshakeTimeout: 4_000
});

const parent: Promise<Peer<typeof parentApi>> = iwpc.parent(
  parentOrigin === null
    ? { remote: parentApi }
    : { remote: parentApi, origin: parentOrigin }
);

const t: LifecycleChild = {
  loadId,
  shows: [],
  states: [],
  error: null,
  add: async (a, b) => (await parent).call.add({ a, b })
};
parent.then(
  (peer) => {
    t.states.push(peer.state);
    peer.onStateChange((state, reason) =>
      t.states.push(reason === undefined ? state : `${state}:${reason}`)
    );
  },
  (error: unknown) => {
    t.error = error instanceof Error ? error.name : String(error);
  }
);

addEventListener('pageshow', (event) => t.shows.push(event.persisted));
(window as unknown as { t: LifecycleChild }).t = t;
