import * as v from 'valibot';

import { createIwpc, defineContract, implement } from '../../src';
import type {
  ChildInfo,
  CloseResult,
  KeptWindow,
  CloseWindowOptions,
  Iwpc,
  Lifetime,
  ParentReloadPolicy,
  Peer,
  WindowNode
} from '../../src';

/**
 * One page of `tree.spec.ts` (`window.t`): a window of the tree that can
 * open, attach, close and adopt others. Query: `parent=1` connects to the
 * opener or parent frame (`parentOrigin=` names its origin); `refuse=1`
 * refuses close requests;
 * `heartbeat=1` runs a heartbeat on the parent connection.
 */
export interface TreePage {
  readonly windowId: string;
  path(): readonly string[];
  /** Connected to its parent (or the error's name). */
  readonly parent: Promise<string>;
  /** Opens `url`; resolves with the child's window id. */
  open(
    url: string,
    options?: {
      lifetime?: Lifetime;
      onParentReload?: ParentReloadPolicy;
      noopener?: boolean;
      adoptTimeout?: number;
      heartbeat?: { interval: number; timeout: number };
    }
  ): Promise<string>;
  /** Adds an iframe and attaches it; resolves with its window id. */
  frame(url: string, lifetime?: Lifetime): Promise<string>;
  closeChild(
    windowId: string,
    options?: CloseWindowOptions
  ): Promise<CloseResult>;
  closeSelf(options?: CloseWindowOptions): Promise<CloseResult>;
  children(): string[];
  frames(): number;
  tree(): Promise<WindowNode>;
  kept(): string[];
  adopt(windowId: string): Promise<string>;
  ping(windowId: string): Promise<string>;
  /** From now on this page ends without telling anyone (no `pagehide` for iwpc). */
  silence(): void;
  /** `peer.close()` on the child: releases it. */
  release(windowId: string): void;
  /** `peer.close()` on this window's parent peer: detaches from it. */
  leaveParent(): Promise<void>;
  /** `iwpc.dispose()` with the page alive. */
  dispose(): void;
  /** The child peer's `lifetime` (`null`: none, as after a release). */
  lifetimeOf(windowId: string): string | null;
  /** The states the child peer went through, in order. */
  peerStates(windowId: string): string[];
  refuse: boolean;
}

const api = defineContract({ ping: { result: v.string() } });
const query = new URLSearchParams(location.search);
let silent = false;
// Registered before iwpc's own listener: a silenced page's `pagehide`
// never reaches iwpc, as if the page crashed.
addEventListener('pagehide', (event) => {
  if (silent) event.stopImmediatePropagation();
});

const t: TreePage = {
  refuse: query.get('refuse') === '1'
} as TreePage;

const iwpc: Iwpc = createIwpc(window, {
  serve: implement(api, { ping: (): string => iwpc.windowId }),
  onCloseRequest: () => !t.refuse,
  closeRequestTimeout: 3_000
});
const peers = new Map<string, Peer<typeof api>>();
const states = new Map<string, string[]>();
const track = (peer: Peer<typeof api>): string => {
  const id = peer.windowId ?? '';
  peers.set(id, peer);
  const seen = [peer.state as string];
  states.set(id, seen);
  peer.onStateChange((state) => seen.push(state));
  return id;
};
let parentPeer: Peer<typeof api> | undefined;
const parentOrigin = query.get('parentOrigin');

Object.assign(t, {
  windowId: iwpc.windowId,
  path: () => iwpc.path,
  parent:
    query.get('parent') === '1'
      ? iwpc
          .parent({
            remote: api,
            ...(parentOrigin === null ? {} : { origin: parentOrigin }),
            ...(query.get('heartbeat') === '1'
              ? { heartbeat: { interval: 1_000, timeout: 3_000 } }
              : {})
          })
          .then(
            (peer) => {
              parentPeer = peer;
              return 'connected';
            },
            (error: unknown) => (error instanceof Error ? error.name : 'error')
          )
      : Promise.resolve('root'),
  open: async (url, options = {}) =>
    track(
      await iwpc.open(new URL(url, location.href), {
        remote: api,
        ...options,
        origin: new URL(url, location.href).origin
      })
    ),
  frame: async (url, lifetime) => {
    const frame = document.createElement('iframe');
    frame.src = url;
    document.body.append(frame);
    const target = frame.contentWindow;
    if (target === null) throw new Error('no frame');
    return track(
      await iwpc.attach(target, {
        remote: api,
        origin: new URL(url, location.href).origin,
        ...(lifetime === undefined ? {} : { lifetime })
      })
    );
  },
  closeChild: (windowId, options) => {
    const peer = peers.get(windowId);
    if (peer === undefined) return Promise.reject(new Error('no such child'));
    return peer.closeWindow(options);
  },
  closeSelf: (options) => iwpc.closeWindow(options),
  children: () => iwpc.children.map((c: ChildInfo) => c.windowId),
  frames: () => document.querySelectorAll('iframe').length,
  tree: () => iwpc.tree(),
  kept: () => iwpc.keptWindows.map((k: KeptWindow) => k.windowId),
  adopt: async (windowId) => track(await iwpc.adopt(windowId, { remote: api })),
  ping: async (windowId) => {
    const peer = peers.get(windowId);
    if (peer === undefined) throw new Error('no such child');
    return peer.call.ping();
  },
  silence: () => {
    silent = true;
  },
  release: (windowId) => {
    peers.get(windowId)?.close();
  },
  leaveParent: async () => {
    await t.parent;
    parentPeer?.close();
  },
  dispose: () => iwpc.dispose(),
  lifetimeOf: (windowId) => peers.get(windowId)?.lifetime ?? null,
  peerStates: (windowId) => states.get(windowId) ?? []
} satisfies Omit<TreePage, 'refuse'>);

(window as unknown as { t: TreePage }).t = t;
document.body.dataset['ready'] = '';
