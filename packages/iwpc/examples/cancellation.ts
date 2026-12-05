import {
  createIwpc,
  defineContract,
  implement,
  type Peer
} from '@silurus/iwpc';
import * as v from 'valibot';

const api = defineContract({
  search: {
    params: v.object({ query: v.string() }),
    result: v.array(v.string())
  }
});

// The callee: `ctx.signal` aborts when the caller cancels or the session ends.
export const iwpc = createIwpc(window, {
  serve: implement(api, {
    search: async ({ query }, { signal }) => {
      const response = await fetch(`/search?q=${query}`, { signal });
      return (await response.json()) as string[];
    }
  }),
  timeout: 10_000 // default for every call of this window (30 s if omitted)
});

// The caller: a timeout and a signal, per call.
export async function search(peer: Peer<typeof api>, query: string) {
  const controller = new AbortController();
  const results = peer.call.search(
    { query },
    { timeout: 2_000, signal: controller.signal }
  );
  // controller.abort() rejects `results` with IwpcAbortError *and* fires the
  // signal of the handler running in the other window.
  return { results, cancel: () => controller.abort() };
}
