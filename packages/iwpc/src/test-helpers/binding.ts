import * as v from 'valibot';
import { vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { CloseReason, Peer, PeerStatus, StateListener } from '../peer';
import type { ChildInfo, CloseGuard, WindowNode } from '../tree/types';
import { windowPair } from './windows';
import type { WindowPair } from './windows';

/**
 * What the tests of every framework binding share: the contracts, a peer
 * whose state the test sets, a real peer whose other window reloads, a
 * `noopener` parent to connect to, and a count of open `BroadcastChannel`s.
 */

export const childApi = defineContract({
  echo: { params: v.object({ text: v.string() }), result: v.string() }
});
export const parentApi = defineContract({
  hello: { result: v.literal('hi') }
});
export const events = defineContract({
  tick: { params: v.object({ n: v.number() }) }
});

export interface FakePeer {
  readonly peer: { state: PeerStatus } & Pick<Peer, 'onStateChange'>;
  readonly listeners: Set<StateListener>;
  /** `reason`: why it closed, as a real peer tells its listeners. */
  set(state: PeerStatus, reason?: CloseReason): void;
}

export function fakePeer(initial: PeerStatus): FakePeer {
  const listeners = new Set<StateListener>();
  const peer = {
    state: initial,
    onStateChange(listener: StateListener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
  return {
    peer,
    listeners,
    set(state, reason) {
      peer.state = state;
      for (const listener of [...listeners]) listener(state, reason);
    }
  };
}

/**
 * A real parent-side peer, connected to a child page that the test reloads
 * with `pair.reload()`: the peer goes `'reconnecting'`, then `'connected'`
 * again, and stays the same object.
 */
export async function reloadablePeer(): Promise<{
  readonly peer: Peer;
  readonly pair: WindowPair;
}> {
  const pair = windowPair({
    childServe: implement(childApi, {
      echo: ({ text }) => text
    }) as unknown as Implementation<ContractDefinition>,
    childRemote: childApi
  });
  const peer = await pair.parent.ready;
  return { peer, pair };
}

/**
 * An `Iwpc` whose `parent()` settles when the test says so: each call
 * returns a new promise, kept in `calls`.
 */
export function pendingParent(): {
  readonly iwpc: Iwpc;
  readonly calls: {
    resolve(peer: FakePeer['peer']): void;
    reject(error: unknown): void;
  }[];
} {
  const calls: {
    resolve(peer: FakePeer['peer']): void;
    reject(error: unknown): void;
  }[] = [];
  const iwpc = {
    parent: () =>
      new Promise((resolve, reject) => {
        calls.push({ resolve, reject });
      })
  } as unknown as Iwpc;
  return { iwpc, calls };
}

/** A child page of the `noopener` kind: it learns its parent from the URL. */
export function childHost(connectionId: string): Window {
  return {
    location: new URL(`https://app.test/child/?__iwpc=${connectionId}`),
    addEventListener() {},
    removeEventListener() {}
  } as unknown as Window;
}

/**
 * A parent page (a real `Iwpc` on the test window, serving `parentApi`) that
 * opened a `noopener` child. `host` is the window to give the binding under
 * test; `child` resolves to the parent's peer for it.
 */
export function openNoopenerParent(): {
  readonly parentIwpc: Iwpc;
  readonly host: Window;
  readonly child: Promise<Peer<typeof childApi>>;
} {
  const opened = vi.spyOn(window, 'open').mockReturnValue(null);
  const parentIwpc = createIwpc(window, {
    serve: implement(parentApi, { hello: () => 'hi' as const })
  });
  // A `noopener` child is on the parent's origin.
  const child = parentIwpc.open(`${window.location.origin}/child/`, {
    remote: childApi,
    noopener: true,
    handshakeTimeout: 5000,
    // A bound child (the default) closes when this page ends (the window
    // tree, #73); the binding tests reload the parent and expect the child
    // to look for the next page, which is what a detached child does.
    lifetime: 'detached'
  });
  child.catch(() => {});
  const url = new URL(String(opened.mock.calls.at(-1)?.[0]));
  return {
    parentIwpc,
    host: childHost(url.searchParams.get('__iwpc') as string),
    child
  };
}

/** Counts the `BroadcastChannel`s that are open; undo with `vi.unstubAllGlobals()`. */
export function trackChannels(): { readonly open: number } {
  const Real = globalThis.BroadcastChannel;
  let open = 0;
  class Tracked extends Real {
    #closed = false;
    constructor(name: string) {
      super(name);
      open++;
    }
    override close() {
      if (!this.#closed) {
        this.#closed = true;
        open--;
      }
      super.close();
    }
  }
  vi.stubGlobal('BroadcastChannel', Tracked);
  return {
    get open() {
      return open;
    }
  };
}

/** Whether `iwpc` was disposed: a disposed instance refuses `bus()`. */
export function isDisposed(iwpc: Iwpc): boolean {
  try {
    iwpc.bus('binding-disposed-probe', events).close();
    return false;
  } catch (error) {
    return (error as Error).name === 'IwpcDisposedError';
  }
}

export const tick = (ms = 0): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The tree part of an `Iwpc` whose children and answers the test sets. */
export interface FakeTree {
  readonly iwpc: Iwpc;
  readonly childListeners: Set<(children: readonly ChildInfo[]) => void>;
  readonly guards: Set<CloseGuard>;
  /** How many times `tree()` was asked. */
  readonly asked: () => number;
  /** Replaces the children and tells the listeners. */
  setChildren(ids: readonly string[]): void;
  /** Asks the guards as a close request would: `true` if all agree. */
  ask(): Promise<boolean>;
}

export function fakeTree(): FakeTree {
  const childListeners = new Set<(children: readonly ChildInfo[]) => void>();
  const guards = new Set<CloseGuard>();
  let children: readonly ChildInfo[] = Object.freeze([]);
  let asked = 0;
  const node = (): WindowNode => ({
    windowId: 'root',
    lifetime: 'root',
    state: 'connected',
    children: children.map((c) => ({
      windowId: c.windowId,
      lifetime: c.lifetime,
      state: 'connected',
      children: []
    }))
  });
  const iwpc = {
    get children() {
      return children;
    },
    onChildrenChange(listener: (children: readonly ChildInfo[]) => void) {
      childListeners.add(listener);
      return () => {
        childListeners.delete(listener);
      };
    },
    tree() {
      asked += 1;
      return Promise.resolve(node());
    },
    addCloseGuard(guard: CloseGuard) {
      guards.add(guard);
      return () => {
        guards.delete(guard);
      };
    }
  } as unknown as Iwpc;
  return {
    iwpc,
    childListeners,
    guards,
    asked: () => asked,
    setChildren(ids) {
      children = Object.freeze(
        ids.map((windowId): ChildInfo => ({
          windowId,
          lifetime: 'bound',
          peer: undefined as unknown as ChildInfo['peer']
        }))
      );
      for (const listener of [...childListeners]) listener(children);
    },
    async ask() {
      const signal = new AbortController().signal;
      const answers = await Promise.all(
        [...guards].map((guard) =>
          Promise.resolve(guard({ from: ['root'], signal }))
        )
      );
      return answers.every(Boolean);
    }
  };
}
