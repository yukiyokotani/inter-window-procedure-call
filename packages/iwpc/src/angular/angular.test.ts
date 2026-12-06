import '@angular/compiler';
import {
  ChangeDetectionStrategy,
  Component,
  EnvironmentInjector,
  createEnvironmentInjector,
  isDevMode,
  provideZonelessChangeDetection,
  runInInjectionContext,
  signal
} from '@angular/core';
import type { Signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting
} from '@angular/platform-browser/testing';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';

import {
  injectBus,
  injectBusListener,
  injectIwpc,
  injectParent,
  injectPeerState
} from '.';
import type { Bus } from '../bus';
import { implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer, PeerStatus } from '../peer';
import {
  childApi,
  events,
  fakePeer,
  isDisposed,
  openNoopenerParent,
  parentApi,
  pendingParent,
  reloadablePeer,
  tick,
  trackChannels
} from '../test-helpers/binding';
import { createMemoryTransportPair } from '../transport';

/**
 * In the Angular runtime: TestBed (zoneless, development mode), with the
 * JIT compiler for the one component that has a template. The functions are
 * called in an injection context of their own (`mount`), which is what a
 * component or a service gives them, or in a real component.
 */
beforeAll(() => {
  TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
});

afterEach(() => {
  TestBed.resetTestingModule();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

beforeEach(() => {
  TestBed.configureTestingModule({
    providers: [provideZonelessChangeDetection()]
  });
});

/**
 * Runs `use` in a new injection context under the root injector, as a
 * component's constructor would; `unmount` destroys that context.
 */
function mount<T>(use: () => T): {
  readonly result: T;
  readonly unmount: () => void;
} {
  const injector = createEnvironmentInjector(
    [],
    TestBed.inject(EnvironmentInjector)
  );
  const result = runInInjectionContext(injector, use);
  // Runs `afterNextRender` callbacks and effects.
  TestBed.tick();
  return { result, unmount: () => injector.destroy() };
}

it('runs in development mode (two change detection passes)', () => {
  expect(isDevMode()).toBe(true);
});

describe('injectIwpc', () => {
  it('is null at injection, an instance after the next render, disposed on destroy', () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector)
    );
    const signalOfIwpc = runInInjectionContext(injector, () => injectIwpc());
    expect(signalOfIwpc()).toBeNull();
    TestBed.tick();
    const iwpc = signalOfIwpc() as Iwpc;
    expect(iwpc).not.toBeNull();
    expect(isDisposed(iwpc)).toBe(false);
    injector.destroy();
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(isDisposed(iwpc)).toBe(true);
    expect(signalOfIwpc()).toBeNull();
  });

  it('a context destroyed before the next render creates nothing', () => {
    const added = vi.spyOn(window, 'addEventListener');
    const injector = createEnvironmentInjector(
      [],
      TestBed.inject(EnvironmentInjector)
    );
    const signalOfIwpc = runInInjectionContext(injector, () => injectIwpc());
    injector.destroy();
    TestBed.tick();
    expect(signalOfIwpc()).toBeNull();
    expect(added).not.toHaveBeenCalledWith('pagehide', expect.any(Function));
  });

  it('a re-mount makes a new instance and the old one stays disposed', () => {
    const first = mount(() => injectIwpc());
    const a = first.result() as Iwpc;
    first.unmount();
    const second = mount(() => injectIwpc());
    const b = second.result() as Iwpc;
    expect(b).not.toBe(a);
    expect(isDisposed(a)).toBe(true);
    expect(isDisposed(b)).toBe(false);
    second.unmount();
    expect(isDisposed(b)).toBe(true);
  });

  it('serves the contract it was given', async () => {
    const [a, b] = createMemoryTransportPair();
    const { result, unmount } = mount(() =>
      injectIwpc({ serve: implement(childApi, { echo: ({ text }) => text }) })
    );
    const other = createIwpc(window);
    const mine = (result() as Iwpc).connect(a, {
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

describe('injectPeerState', () => {
  it('is undefined without a peer and follows the signal afterwards', () => {
    const fake = fakePeer('connecting');
    const peer = signal<typeof fake.peer | null>(null);
    const { result, unmount } = mount(() => injectPeerState(peer));
    expect(result()).toBeUndefined();
    peer.set(fake.peer);
    // Right at once: the value is computed from the peer.
    expect(result()).toBe('connecting');
    TestBed.tick();
    fake.set('connected');
    expect(result()).toBe('connected');
    fake.set('reconnecting');
    expect(result()).toBe('reconnecting');
    // One subscription per peer object.
    expect(fake.listeners.size).toBe(1);
    peer.set(null);
    TestBed.tick();
    expect(result()).toBeUndefined();
    expect(fake.listeners.size).toBe(0);
    unmount();
  });

  it('accepts a peer itself, and unsubscribes on destroy', () => {
    const fake = fakePeer('connected');
    const { result, unmount } = mount(() => injectPeerState(fake.peer));
    expect(result()).toBe('connected');
    expect(fake.listeners.size).toBe(1);
    unmount();
    expect(fake.listeners.size).toBe(0);
  });
});

describe('injectParent', () => {
  it('connects to the parent, follows its state, and ends with the instance', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const { result, unmount } = mount(() => {
      const iwpc = injectIwpc({
        host,
        serve: implement(childApi, { echo: ({ text }) => text })
      });
      return injectParent(iwpc, { remote: parentApi });
    });
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();
    await vi.waitFor(() => expect(result.state()).toBe('connected'), {
      timeout: 3000
    });
    const peer = result.peer() as Peer<typeof parentApi>;
    await expect(peer.call.hello()).resolves.toBe('hi');
    expect(result.error()).toBeNull();
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');

    unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();
  });

  it('reports a handshake failure as `error`', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const { result, unmount } = mount(() =>
      injectParent(injectIwpc(), { remote: parentApi })
    );
    await vi.waitFor(() => expect(result.error()).not.toBeNull());
    expect(result.error()).toMatchObject({ name: 'IwpcHandshakeError' });
    expect(result.peer()).toBeNull();
    expect(result.state()).toBe('closed');
    unmount();
  });

  it('the connection outlives a context that only called injectParent', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const root = mount(() => injectIwpc({ host }));
    const inner = mount(() => injectParent(root.result, { remote: parentApi }));
    await vi.waitFor(() => expect(inner.result.state()).toBe('connected'), {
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

describe('injectParent while parent() is pending', () => {
  it('destroying first leaves nothing on the peer that arrives later', async () => {
    const pending = pendingParent();
    const { result, unmount } = mount(() =>
      injectParent(pending.iwpc, { remote: parentApi })
    );
    expect(pending.calls).toHaveLength(1);
    unmount();
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(0);
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();
  });

  it('swapping the instance ignores the answer of the previous one', async () => {
    const a = pendingParent();
    const b = pendingParent();
    const iwpc = signal<Iwpc | null>(a.iwpc);
    const { result, unmount } = mount(() =>
      injectParent(iwpc, { remote: parentApi })
    );
    iwpc.set(b.iwpc);
    TestBed.tick();
    const stale = fakePeer('connected');
    a.calls[0]?.resolve(stale.peer);
    await tick();
    expect(stale.listeners.size).toBe(0);
    expect(result.state()).toBe('connecting');
    expect(result.peer()).toBeNull();

    const live = fakePeer('connected');
    b.calls[0]?.resolve(live.peer);
    await tick();
    expect(result.peer()).toBe(live.peer);
    expect(result.state()).toBe('connected');
    live.set('reconnecting');
    expect(result.state()).toBe('reconnecting');
    unmount();
    expect(live.listeners.size).toBe(0);
  });

  it('an answer of the previous instance before the next change detection is not shown', async () => {
    const a = pendingParent();
    const b = pendingParent();
    const iwpc = signal<Iwpc | null>(a.iwpc);
    const { result, unmount } = mount(() =>
      injectParent(iwpc, { remote: parentApi })
    );
    // No tick: the effect still holds the subscription to the old source.
    iwpc.set(b.iwpc);
    const stale = fakePeer('connected');
    a.calls[0]?.resolve(stale.peer);
    await Promise.resolve();
    expect(result.peer()).toBeNull();
    expect(result.state()).toBe('connecting');
    TestBed.tick();
    expect(stale.listeners.size).toBe(0);
    unmount();
  });
});

describe('injectBus and injectBusListener', () => {
  it('delivers emits from another window while the context lives', async () => {
    const received: number[] = [];
    const { result, unmount } = mount(() => {
      const iwpc = injectIwpc();
      const bus = injectBus(iwpc, 'angular-test', events);
      injectBusListener(bus, 'tick', ({ n }) => received.push(n));
      return bus;
    });
    await vi.waitFor(() => expect(result()).not.toBeNull());
    TestBed.tick();
    const other = createIwpc(window);
    const sender = other.bus('angular-test', events);
    await tick(20);
    sender.emit.tick({ n: 1 });
    await vi.waitFor(() => expect(received).toEqual([1]));
    unmount();
    expect(result()).toBeNull();
    sender.emit.tick({ n: 2 });
    await tick(30);
    expect(received).toEqual([1]);
    other.dispose();
  });

  it('a name change opens the new bus before closing the old one', () => {
    const log: string[] = [];
    const iwpc = {
      bus: (busName: string) => {
        log.push(`open ${busName}`);
        return { name: busName, close: () => log.push(`close ${busName}`) };
      }
    } as unknown as Iwpc;
    const name = signal('a');
    const { result, unmount } = mount(() => injectBus(iwpc, name, events));
    const nameOf = (bus: Bus<typeof events> | null) =>
      (bus as unknown as { name: string } | null)?.name;
    expect(nameOf(result())).toBe('a');
    name.set('b');
    TestBed.tick();
    expect(log).toEqual(['open a', 'open b', 'close a']);
    expect(nameOf(result())).toBe('b');
    unmount();
    expect(log).toEqual(['open a', 'open b', 'close a', 'close b']);
  });

  it('fast mount and unmount leaks no BroadcastChannel', () => {
    const channels = trackChannels();
    for (let i = 0; i < 20; i++) {
      const { unmount } = mount(() => {
        const iwpc = injectIwpc();
        const bus = injectBus(iwpc, 'angular-leak', events);
        injectBusListener(bus, 'tick', () => {});
      });
      TestBed.tick();
      expect(channels.open).toBeGreaterThan(0);
      unmount();
    }
    expect(channels.open).toBe(0);
  });
});

describe('in a component (JIT, development mode)', () => {
  class AppComponent {
    static peer: Signal<Pick<Peer, 'state' | 'onStateChange'> | null> =
      signal(null);
    readonly iwpc = injectIwpc();
    readonly parent = injectParent(this.iwpc, { remote: parentApi });
    readonly bus = injectBus(this.iwpc, 'angular-component', events);
    readonly childState: Signal<PeerStatus | undefined> = injectPeerState(
      AppComponent.peer
    );
  }
  const App = Component({
    selector: 'iwpc-test-app',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template:
      '{{ iwpc() === null ? "null" : "iwpc" }}|{{ parent.state() }}|{{ bus() === null ? "null" : "bus" }}|{{ childState() }}'
  })(AppComponent);

  it('renders the signals, re-renders across a reload, and disposes with the component', async () => {
    const { peer, pair } = await reloadablePeer();
    const held = signal<Peer | null>(null);
    AppComponent.peer = held;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = TestBed.createComponent(App);
    const text = (): string =>
      (fixture.nativeElement as HTMLElement).textContent ?? '';
    // `detectChanges` renders until nothing is pending, so the instance and
    // the bus are there after it (the state before: 'is null at injection').
    fixture.detectChanges();
    await fixture.whenStable();
    await vi.waitFor(() => expect(text()).toMatch(/^iwpc\|\w+\|bus\|$/));
    const iwpc = fixture.componentInstance.iwpc() as Iwpc;
    expect(isDisposed(iwpc)).toBe(false);

    held.set(peer);
    await fixture.whenStable();
    expect(text()).toMatch(/\|connected$/);
    const rendered: string[] = [];
    const off = peer.onStateChange(() => {
      // `detectChanges` in development mode also runs the second pass that
      // throws if a binding changed between the two.
      fixture.detectChanges();
      rendered.push(text().split('|').at(-1) as string);
    });
    pair.reload();
    await vi.waitFor(() =>
      expect(rendered).toEqual(['reconnecting', 'connected'])
    );
    off();

    fixture.destroy();
    expect(isDisposed(iwpc)).toBe(true);
    expect(errors).not.toHaveBeenCalled();
    pair.parent.close();
    pair.child.close();
  });
});
