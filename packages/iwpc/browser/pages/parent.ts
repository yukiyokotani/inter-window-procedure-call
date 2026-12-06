import { createIwpc, implement } from '../../src';
import type { Peer } from '../../src';
import { childApi, parentApi } from './contracts';

/** What the Playwright specs drive in the parent page (`window.t`). */
export interface ParentTest {
  child: Peer<typeof childApi> | null;
  first: Peer<typeof childApi> | null;
  /** `state[:reason]` for every state change of the child peer. */
  states: string[];
  /** `url` and `origin` open a child on another origin (default: this one). */
  open(options: {
    noopener: boolean;
    url?: string;
    origin?: string;
  }): Promise<string>;
  attach(src: string, origin?: string): Promise<string>;
  /** Starts a call that never settles; its error name lands in `pending`. */
  hang(): void;
  pending: Promise<string> | null;
  abortHang(): Promise<string>;
  sameAsFirst(): boolean;
  removeFrame(): void;
  reloadFrame(): void;
}

const iwpc = createIwpc(window, {
  serve: implement(parentApi, { add: ({ a, b }) => a + b }),
  timeout: 10_000,
  handshakeTimeout: 4_000
});

let frame: HTMLIFrameElement | null = null;

const adopt = (peer: Peer<typeof childApi>): string => {
  t.child = peer;
  t.first ??= peer;
  peer.onStateChange((state, reason) =>
    t.states.push(reason === undefined ? state : `${state}:${reason}`)
  );
  return peer.state;
};

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : String(error);

const t: ParentTest = {
  child: null,
  first: null,
  states: [],
  pending: null,
  async open({ noopener, url, origin }) {
    const peer = await iwpc.open(url ?? '/child.html', {
      remote: childApi,
      noopener,
      width: 400,
      height: 300,
      ...(origin === undefined ? {} : { origin })
    });
    return adopt(peer);
  },
  async attach(src, origin) {
    frame = document.createElement('iframe');
    frame.src = src;
    document.body.append(frame);
    const target = frame.contentWindow;
    if (target === null) throw new Error('no contentWindow');
    try {
      const peer = await iwpc.attach(
        target,
        origin === undefined
          ? { remote: childApi }
          : { remote: childApi, origin }
      );
      return adopt(peer);
    } catch (error) {
      return errorName(error);
    }
  },
  hang() {
    const child = t.child;
    if (child === null) throw new Error('not connected');
    t.pending = child.call.hang().then(String, errorName);
  },
  async abortHang() {
    const child = t.child;
    if (child === null) throw new Error('not connected');
    const controller = new AbortController();
    const call = child.call
      .hang({ signal: controller.signal })
      .then(String, errorName);
    // Abort once the request is surely on its way.
    await child.call.echo({ s: 'sync' });
    controller.abort();
    return call;
  },
  sameAsFirst: () => t.child !== null && t.child === t.first,
  removeFrame() {
    frame?.remove();
  },
  reloadFrame() {
    // Navigating again reloads the page; contentWindow stays the same.
    if (frame !== null) frame.src = `${frame.src}`;
  }
};

(window as unknown as { t: ParentTest }).t = t;
document.body.dataset['ready'] = 'true';
