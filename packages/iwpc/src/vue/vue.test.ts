import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createApp,
  createSSRApp,
  defineComponent,
  effectScope,
  h,
  nextTick,
  ref,
  shallowRef,
  watch
} from 'vue';
import { renderToString } from 'vue/server-renderer';

import {
  useBus,
  useBusListener,
  useChildren,
  useCloseGuard,
  useIwpc,
  useParent,
  usePeerState,
  useWindowTree
} from '.';
import { implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer } from '../peer';
import {
  childApi,
  events,
  fakePeer,
  fakeTree,
  isDisposed,
  openNoopenerParent,
  parentApi,
  pendingParent,
  reloadablePeer,
  tick,
  trackChannels
} from '../test-helpers/binding';
import { createMemoryTransportPair } from '../transport';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

/** Mounts a component whose `setup` is `use`; `result` is what it returned. */
function mount<T>(use: () => T): {
  readonly result: T;
  readonly unmount: () => void;
} {
  let result: T | undefined;
  const app = createApp(
    defineComponent({
      setup() {
        result = use();
        return () => h('i');
      }
    })
  );
  const el = document.createElement('div');
  document.body.append(el);
  app.mount(el);
  return {
    result: result as T,
    unmount: () => {
      app.unmount();
      el.remove();
    }
  };
}

describe('useIwpc', () => {
  it('is null in setup, an instance once mounted, disposed on unmount', () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    let inSetup: Iwpc | null | undefined;
    const { result, unmount } = mount(() => {
      const iwpc = useIwpc();
      inSetup = iwpc.value;
      return iwpc;
    });
    expect(inSetup).toBeNull();
    const iwpc = result.value as Iwpc;
    expect(iwpc).not.toBeNull();
    expect(isDisposed(iwpc)).toBe(false);
    unmount();
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(isDisposed(iwpc)).toBe(true);
    expect(result.value).toBeNull();
  });

  it('a re-mount makes a new instance and the old one stays disposed', () => {
    const first = mount(() => useIwpc());
    const a = first.result.value as Iwpc;
    first.unmount();
    const second = mount(() => useIwpc());
    const b = second.result.value as Iwpc;
    expect(b).not.toBe(a);
    expect(isDisposed(a)).toBe(true);
    expect(isDisposed(b)).toBe(false);
    second.unmount();
    expect(isDisposed(b)).toBe(true);
  });

  it('keeps one instance across re-renders of the component', async () => {
    const count = ref(0);
    let iwpc: { readonly value: Iwpc | null } | undefined;
    const renders = vi.fn();
    const app = createApp(
      defineComponent({
        setup() {
          iwpc = useIwpc();
          return () => (renders(), h('i', count.value));
        }
      })
    );
    app.mount(document.createElement('div'));
    const first = iwpc?.value;
    count.value++;
    await nextTick();
    count.value++;
    await nextTick();
    expect(renders.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(iwpc?.value).toBe(first);
    app.unmount();
  });

  it('in a detached effect scope: created at once, disposed with the scope', () => {
    const scope = effectScope();
    const iwpc = scope.run(() => useIwpc());
    const instance = iwpc?.value as Iwpc;
    expect(instance).not.toBeNull();
    scope.stop();
    expect(isDisposed(instance)).toBe(true);
  });

  it('with no window (a server render) nothing is created, even with a host', () => {
    const host = window;
    vi.stubGlobal('window', undefined);
    const scope = effectScope();
    expect(scope.run(() => useIwpc({ host }))?.value).toBeNull();
    scope.stop();
  });

  it('serves the contract it was given', async () => {
    const [a, b] = createMemoryTransportPair();
    const { result, unmount } = mount(() =>
      useIwpc({ serve: implement(childApi, { echo: ({ text }) => text }) })
    );
    const other = createIwpc(window);
    const mine = (result.value as Iwpc).connect(a, {
      remote: parentApi,
      role: 'child'
    });
    const theirs = other.connect(b, { remote: childApi, role: 'parent' });
    const [, peer] = await Promise.all([mine, theirs]);
    await expect(peer.call.echo({ text: 'x' })).resolves.toBe('x');
    unmount();
    other.dispose();
  });
});

describe('usePeerState', () => {
  it('is undefined without a peer and follows the ref afterwards', () => {
    const fake = fakePeer('connecting');
    const peer = shallowRef<typeof fake.peer | null>(null);
    const { result, unmount } = mount(() => usePeerState(peer));
    expect(result.value).toBeUndefined();
    peer.value = fake.peer;
    expect(result.value).toBe('connecting');
    fake.set('connected');
    expect(result.value).toBe('connected');
    fake.set('reconnecting');
    expect(result.value).toBe('reconnecting');
    // One subscription per peer object.
    expect(fake.listeners.size).toBe(1);
    peer.value = null;
    expect(result.value).toBeUndefined();
    expect(fake.listeners.size).toBe(0);
    unmount();
  });

  it('accepts a peer and a getter, and unsubscribes on unmount', () => {
    const fake = fakePeer('connected');
    const { result, unmount } = mount(() => ({
      plain: usePeerState(fake.peer),
      getter: usePeerState(() => fake.peer)
    }));
    expect(result.plain.value).toBe('connected');
    expect(result.getter.value).toBe('connected');
    expect(fake.listeners.size).toBe(2);
    unmount();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    expect(result.plain.value).toBe('connected');
  });

  it('re-renders a component across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const el = document.createElement('div');
    const rendered: string[] = [];
    const app = createApp(
      defineComponent({
        setup() {
          const state = usePeerState(peer);
          return () => (
            rendered.push(String(state.value)),
            h('p', state.value)
          );
        }
      })
    );
    app.mount(el);
    expect(el.textContent).toBe('connected');
    pair.reload();
    await vi.waitFor(() => expect(rendered).toContain('reconnecting'));
    await vi.waitFor(() => expect(el.textContent).toBe('connected'));
    expect(rendered.at(-1)).toBe('connected');
    app.unmount();
    pair.parent.close();
    pair.child.close();
  });
});

describe('useParent', () => {
  it('connects to the parent, follows its state, and ends with the instance', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const { result, unmount } = mount(() => {
      const iwpc = useIwpc({
        host,
        serve: implement(childApi, { echo: ({ text }) => text })
      });
      return useParent(iwpc, { remote: parentApi });
    });
    expect(result.state.value).toBe('connecting');
    expect(result.peer.value).toBeNull();
    await vi.waitFor(() => expect(result.state.value).toBe('connected'), {
      timeout: 3000
    });
    const peer = result.peer.value as Peer<typeof parentApi>;
    await expect(peer.call.hello()).resolves.toBe('hi');
    expect(result.error.value).toBeNull();
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');

    unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });

  it('reports a handshake failure as `error`', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const { result, unmount } = mount(() =>
      useParent(useIwpc(), { remote: parentApi })
    );
    await vi.waitFor(() => expect(result.error.value).not.toBeNull());
    expect(result.error.value).toMatchObject({ name: 'IwpcHandshakeError' });
    expect(result.peer.value).toBeNull();
    expect(result.state.value).toBe('closed');
    unmount();
  });

  it('the connection outlives a component that only called useParent', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const root = mount(() => useIwpc({ host }));
    const inner = mount(() => useParent(root.result, { remote: parentApi }));
    await vi.waitFor(() => expect(inner.result.state.value).toBe('connected'), {
      timeout: 3000
    });
    const child = await childPeer;
    inner.unmount();
    await tick(30);
    expect(child.state).toBe('connected');
    root.unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });
});

describe('useParent while parent() is pending', () => {
  it('unmounting first leaves nothing on the peer that arrives later', async () => {
    const pending = pendingParent();
    const { result, unmount } = mount(() =>
      useParent(pending.iwpc, { remote: parentApi })
    );
    expect(pending.calls).toHaveLength(1);
    unmount();
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(0);
    expect(result.state.value).toBe('connecting');
    expect(result.peer.value).toBeNull();
  });

  // #82: the parent page reloaded or went away.
  it('connects anew when the peer closes for a reason other than dispose', async () => {
    const pending = pendingParent();
    const { result, unmount } = mount(() =>
      useParent(pending.iwpc, { remote: parentApi })
    );
    const first = fakePeer('connected');
    pending.calls[0]?.resolve(first.peer);
    await tick();
    expect(result.peer.value).toBe(first.peer);
    first.set('closed', 'bye');
    expect(result.peer.value).toBeNull();
    expect(result.state.value).toBe('connecting');
    expect(pending.calls).toHaveLength(2);
    const second = fakePeer('connected');
    pending.calls[1]?.resolve(second.peer);
    await tick();
    expect(result.peer.value).toBe(second.peer);
    expect(result.state.value).toBe('connected');
    // Its own dispose does not connect anew.
    second.set('closed', 'disposed');
    expect(result.peer.value).toBe(second.peer);
    expect(result.state.value).toBe('closed');
    expect(pending.calls).toHaveLength(2);
    unmount();
  });

  it('swapping the instance ignores the answer of the previous one', async () => {
    const a = pendingParent();
    const b = pendingParent();
    const iwpc = shallowRef<Iwpc | null>(a.iwpc);
    const { result, unmount } = mount(() =>
      useParent(iwpc, { remote: parentApi })
    );
    iwpc.value = b.iwpc;
    const stale = fakePeer('connected');
    a.calls[0]?.resolve(stale.peer);
    await tick();
    expect(stale.listeners.size).toBe(0);
    expect(result.state.value).toBe('connecting');
    expect(result.peer.value).toBeNull();

    const live = fakePeer('connected');
    b.calls[0]?.resolve(live.peer);
    await tick();
    expect(result.peer.value).toBe(live.peer);
    expect(result.state.value).toBe('connected');
    live.set('reconnecting');
    expect(result.state.value).toBe('reconnecting');
    unmount();
    expect(live.listeners.size).toBe(0);
  });

  it('a scope stopped by a sync watcher of the peer leaves no listener', async () => {
    const pending = pendingParent();
    const scope = effectScope();
    scope.run(() => {
      const { peer } = useParent(pending.iwpc, { remote: parentApi });
      watch(peer, (current) => current !== null && scope.stop(), {
        flush: 'sync'
      });
    });
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(0);
  });
});

describe('useBus and useBusListener', () => {
  it('delivers emits from another window while mounted', async () => {
    const received: number[] = [];
    const { result, unmount } = mount(() => {
      const iwpc = useIwpc();
      const bus = useBus(iwpc, 'vue-test', events);
      useBusListener(bus, 'tick', ({ n }) => received.push(n));
      return bus;
    });
    expect(result.value).not.toBeNull();
    const other = createIwpc(window);
    const sender = other.bus('vue-test', events);
    await tick(20);
    sender.emit.tick({ n: 1 });
    await vi.waitFor(() => expect(received).toEqual([1]));
    unmount();
    expect(result.value).toBeNull();
    sender.emit.tick({ n: 2 });
    await tick(30);
    expect(received).toEqual([1]);
    other.dispose();
  });

  it('a name change opens the new bus before closing the old one', () => {
    const name = ref('a');
    const seen: (string | null)[] = [];
    const closed: string[] = [];
    const iwpc = {
      bus: (busName: string) => ({
        name: busName,
        close: () => closed.push(busName)
      })
    } as unknown as Iwpc;
    const scope = effectScope();
    scope.run(() => {
      const bus = useBus(iwpc, name, events);
      // A sync watcher sees every value the ref takes.
      watch(
        bus,
        (current) =>
          seen.push(
            (current as unknown as { name: string } | null)?.name ?? null
          ),
        { immediate: true, flush: 'sync' }
      );
    });
    name.value = 'b';
    expect(seen).toEqual(['a', 'b']);
    expect(closed).toEqual(['a']);
    scope.stop();
    expect(closed).toEqual(['a', 'b']);
  });

  // #82 finding 26.
  it('a name change after the instance was disposed gives null and does not throw', () => {
    const iwpc = createIwpc(window);
    const name = ref('a');
    const scope = effectScope();
    const bus = scope.run(() => useBus(iwpc, name, events));
    expect(bus?.value).not.toBeNull();
    iwpc.dispose();
    expect(() => {
      name.value = 'b';
    }).not.toThrow();
    expect(bus?.value).toBeNull();
    scope.stop();
    // Opened on a disposed instance from the start.
    const late = effectScope();
    expect(late.run(() => useBus(iwpc, 'c', events))?.value).toBeNull();
    late.stop();
  });

  // #82 finding 20(5): the `bus()` calls of one `Iwpc` with one name share
  // one channel, so two components of one window that each open the bus do
  // not hear each other: a window does not receive its own emits.
  it('an emit does not reach a listener of another component in the same window', async () => {
    const iwpc = createIwpc(window);
    const received: number[] = [];
    const a = mount(() => useBus(iwpc, 'vue-same-window', events));
    const b = mount(() => {
      const bus = useBus(iwpc, 'vue-same-window', events);
      useBusListener(bus, 'tick', ({ n }) => received.push(n));
    });
    try {
      a.result.value?.emit.tick({ n: 1 });
      await tick(30);
      expect(received).toEqual([]);
    } finally {
      a.unmount();
      b.unmount();
      iwpc.dispose();
    }
  });

  it('fast mount and unmount leaks no BroadcastChannel', () => {
    const channels = trackChannels();
    for (let i = 0; i < 20; i++) {
      const { unmount } = mount(() => {
        const iwpc = useIwpc();
        const bus = useBus(iwpc, 'vue-leak', events);
        useBusListener(bus, 'tick', () => {});
      });
      expect(channels.open).toBeGreaterThan(0);
      unmount();
    }
    expect(channels.open).toBe(0);
  });
});

describe('hydration', () => {
  it('the client renders what the server rendered, then connects', async () => {
    const App = defineComponent({
      setup() {
        const iwpc = useIwpc();
        const { state } = useParent(iwpc, { remote: parentApi });
        const bus = useBus(iwpc, 'vue-hydrate', events);
        return () =>
          h(
            'p',
            `${iwpc.value === null ? 'none' : 'iwpc'}|${state.value}|${bus.value === null ? 'none' : 'bus'}`
          );
      }
    });
    // The server render, done here with a DOM present: `onMounted` does not
    // run in it. (Without a DOM: vue.ssr.test.ts.)
    const html = await renderToString(createSSRApp(App));
    expect(html).toBe('<p>none|connecting|none</p>');
    const el = document.createElement('div');
    el.innerHTML = html;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const app = createSSRApp(App);
    app.mount(el);
    await nextTick();
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    expect(el.textContent).toMatch(/^iwpc\|(connecting|closed)\|bus$/);
    app.unmount();
  });
});

describe('the window tree (#73)', () => {
  it('useChildren follows the instance ref and its children', () => {
    const fake = fakeTree();
    const iwpc = shallowRef<Iwpc | null>(null);
    const { result, unmount } = mount(() => useChildren(iwpc));
    expect(result.value).toEqual([]);
    iwpc.value = fake.iwpc;
    fake.setChildren(['a']);
    expect(result.value.map((c) => c.windowId)).toEqual(['a']);
    iwpc.value = null;
    expect(result.value).toEqual([]);
    expect(fake.childListeners.size).toBe(0);
    unmount();
  });

  it('useWindowTree shows the latest answer and stops asking with its scope', async () => {
    const fake = fakeTree();
    const { result, unmount } = mount(() => useWindowTree(fake.iwpc));
    await tick();
    expect(result.value?.windowId).toBe('root');
    fake.setChildren(['a']);
    await tick();
    expect(result.value?.children.map((c) => c.windowId)).toEqual(['a']);
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('useWindowTree follows options given as a ref: a change asks anew (#95 review, B5)', async () => {
    const fake = fakeTree();
    const options = ref<{ timeout?: number }>({ timeout: 1_000 });
    const { result, unmount } = mount(() => useWindowTree(fake.iwpc, options));
    await tick();
    expect(result.value?.windowId).toBe('root');
    const asked = fake.asked();
    options.value = { timeout: 2_000 };
    await tick();
    expect(fake.asked()).toBe(asked + 1);
    unmount();
    expect(fake.childListeners.size).toBe(0);
  });

  it('useCloseGuard holds the guard for the life of the scope', async () => {
    const fake = fakeTree();
    const { unmount } = mount(() => useCloseGuard(fake.iwpc, () => false));
    expect(await fake.ask()).toBe(false);
    unmount();
    expect(fake.guards.size).toBe(0);
  });
});
