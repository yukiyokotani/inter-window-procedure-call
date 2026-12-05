import { createIwpc, implement } from '../../src';
import type { Peer } from '../../src';
import { childApi, parentApi } from './contracts';

/**
 * Parent page of `lifecycle.spec.ts` (`window.t`): the back/forward cache
 * and sandboxed frames.
 */
export interface LifecycleParent {
  /** A random id per page load: unchanged after a back/forward-cache restore. */
  readonly loadId: string;
  /** `event.persisted` of every `pageshow`. */
  readonly shows: boolean[];
  /** `state[:reason]` of every change of the current child peer. */
  states: string[];
  child: Peer<typeof childApi> | null;
  /**
   * `frame`: give the iframe `sandbox="allow-scripts"` (an opaque origin);
   * `sandboxed`: the `attach()` option.
   */
  attach(
    src: string,
    options?: { frame?: 'sandbox'; sandboxed?: boolean }
  ): Promise<string>;
  open(options: { noopener: boolean }): Promise<string>;
  echo(s: string): Promise<string>;
  /** Starts a call that never settles; its outcome lands in `pending`. */
  hang(): void;
  pending: Promise<string> | null;
}

const iwpc = createIwpc(window, {
  serve: implement(parentApi, { add: ({ a, b }) => a + b }),
  timeout: 10_000,
  handshakeTimeout: 4_000
});

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : String(error);

const adopt = (peer: Peer<typeof childApi>): string => {
  t.child = peer;
  t.states = [];
  peer.onStateChange((state, reason) =>
    t.states.push(reason === undefined ? state : `${state}:${reason}`)
  );
  return peer.state;
};

const t: LifecycleParent = {
  loadId: crypto.randomUUID(),
  shows: [],
  states: [],
  child: null,
  pending: null,
  async attach(src, options = {}) {
    const frame = document.createElement('iframe');
    if (options.frame === 'sandbox') frame.sandbox.add('allow-scripts');
    frame.src = src;
    document.body.append(frame);
    const target = frame.contentWindow;
    if (target === null) throw new Error('no contentWindow');
    try {
      return adopt(
        await iwpc.attach(target, {
          remote: childApi,
          sandboxed: options.sandboxed
        })
      );
    } catch (error) {
      return errorName(error);
    }
  },
  async open({ noopener }) {
    try {
      return adopt(
        await iwpc.open('/lc-child.html', {
          remote: childApi,
          noopener,
          width: 400,
          height: 300
        })
      );
    } catch (error) {
      return errorName(error);
    }
  },
  async echo(s) {
    if (t.child === null) throw new Error('no child');
    return t.child.call.echo({ s });
  },
  hang() {
    if (t.child === null) throw new Error('no child');
    t.pending = t.child.call.hang().then(String, errorName);
  }
};

addEventListener('pageshow', (event) => t.shows.push(event.persisted));
(window as unknown as { t: LifecycleParent }).t = t;
document.body.dataset['ready'] = '';
