import { flushSync, mount, unmount } from 'svelte';
import { get } from 'svelte/store';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { implement } from '../contract';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import {
  childApi,
  events,
  isDisposed,
  openNoopenerParent,
  reloadablePeer,
  tick,
  trackChannels
} from '../test-helpers/binding';
import App from './fixtures/App.svelte';
import Runes from './fixtures/Runes.svelte';
import { createAppStores } from './fixtures/stores';
import type { AppStores } from './fixtures/stores';

/**
 * The stores in compiled Svelte 5 components (the `svelte-5` project of
 * vitest.config.ts: the Svelte compiler, and Svelte's browser build).
 * `App.svelte` reads every store with `$store`.
 */
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

function render(stores: AppStores, received: number[] = []) {
  const target = document.createElement('div');
  document.body.append(target);
  const app = mount(App, { target, props: { stores, received } });
  flushSync();
  const text = (id: string): string | null | undefined =>
    target.querySelector(`[data-testid="${id}"]`)?.textContent;
  return {
    text,
    unmount: async () => {
      await unmount(app);
      target.remove();
    }
  };
}

describe('a component using the stores with $store', () => {
  it('first renders what a server renders, then gets the instance; unmount disposes it', async () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    const stores = createAppStores();
    const view = render(stores);
    // Same text as the server render in svelte.server.test.ts.
    expect(view.text('iwpc')).toBe('null');
    expect(view.text('parent')).toBe('connecting|null|null');
    expect(view.text('bus')).toBe('null');
    expect(view.text('child')).toBe('undefined');

    await vi.waitFor(() => expect(view.text('iwpc')).toBe('iwpc'));
    expect(view.text('bus')).toBe('bus');
    let instance: Iwpc | null = null;
    const stop = stores.iwpc.subscribe((value) => (instance = value));
    stop();
    expect(instance).not.toBeNull();
    expect(isDisposed(instance as unknown as Iwpc)).toBe(false);

    await view.unmount();
    expect(isDisposed(instance as unknown as Iwpc)).toBe(true);
    expect(removed).toHaveBeenCalledWith('pagehide', expect.any(Function));
    expect(get(stores.iwpc)).toBeNull();
  });

  it('a re-mount on the same stores makes a new instance', async () => {
    const stores = createAppStores();
    const seen: Iwpc[] = [];
    const first = render(stores);
    await vi.waitFor(() => expect(first.text('iwpc')).toBe('iwpc'));
    stores.iwpc.subscribe((value) => value !== null && seen.push(value))();
    await first.unmount();

    const second = render(stores);
    expect(second.text('iwpc')).toBe('null');
    await vi.waitFor(() => expect(second.text('iwpc')).toBe('iwpc'));
    stores.iwpc.subscribe((value) => value !== null && seen.push(value))();
    expect(seen).toHaveLength(2);
    expect(seen[1]).not.toBe(seen[0]);
    expect(isDisposed(seen[0] as Iwpc)).toBe(true);
    expect(isDisposed(seen[1] as Iwpc)).toBe(false);
    await second.unmount();
    expect(isDisposed(seen[1] as Iwpc)).toBe(true);
  });

  it('renders the parent connection: connected, and a failed handshake', async () => {
    const { parentIwpc, host, child: childPeer } = openNoopenerParent();
    const view = render(
      createAppStores({
        host,
        serve: implement(childApi, { echo: ({ text }) => text })
      })
    );
    await vi.waitFor(
      () => expect(view.text('parent')).toBe('connected|peer|null'),
      { timeout: 3000 }
    );
    const child = await childPeer;
    await expect(child.call.echo({ text: 'ping' })).resolves.toBe('ping');
    await view.unmount();
    await vi.waitFor(() => expect(child.state).not.toBe('connected'));
    parentIwpc.dispose();

    // happy-dom: no opener, no parent frame, no channel in the URL.
    const failing = render(createAppStores());
    await vi.waitFor(() =>
      expect(failing.text('parent')).toBe('closed|null|IwpcHandshakeError')
    );
    await failing.unmount();
  });

  it('re-renders the peer state across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const stores = createAppStores();
    const view = render(stores);
    expect(view.text('child')).toBe('undefined');
    stores.child.set(peer);
    flushSync();
    expect(view.text('child')).toBe('connected');

    const rendered: string[] = [];
    const stop = stores.childState.subscribe((state) => {
      flushSync();
      rendered.push(`${state}:${view.text('child')}`);
    });
    pair.reload();
    await vi.waitFor(() =>
      expect(rendered).toEqual([
        'connected:connected',
        'reconnecting:reconnecting',
        'connected:connected'
      ])
    );
    stop();
    await view.unmount();
    pair.parent.close();
    pair.child.close();
  });

  it('onBus in onMount receives emits until the component unmounts', async () => {
    const received: number[] = [];
    const view = render(createAppStores({}, 'svelte-component'), received);
    await vi.waitFor(() => expect(view.text('bus')).toBe('bus'));
    const other = createIwpc(window);
    const sender = other.bus('svelte-component', events);
    await tick(20);
    sender.emit.tick({ n: 1 });
    await vi.waitFor(() => expect(received).toEqual([1]));
    await view.unmount();
    sender.emit.tick({ n: 2 });
    await tick(30);
    expect(received).toEqual([1]);
    other.dispose();
  });

  it('fast mount and unmount leaks no BroadcastChannel', async () => {
    const channels = trackChannels();
    for (let i = 0; i < 20; i++) {
      const view = render(createAppStores({}, 'svelte-leak'));
      if (i % 2 === 0) {
        await vi.waitFor(() => expect(view.text('bus')).toBe('bus'));
        expect(channels.open).toBeGreaterThan(0);
      }
      await view.unmount();
    }
    await tick();
    expect(channels.open).toBe(0);
  });
});

describe('a runes-mode component using fromStore', () => {
  it('follows the stores through `.current`', async () => {
    const { peer, pair } = await reloadablePeer();
    const stores = createAppStores();
    const target = document.createElement('div');
    const app = mount(Runes, { target, props: { stores } });
    flushSync();
    const text = () => target.querySelector('p')?.textContent;
    expect(text()).toBe('null|undefined');
    await vi.waitFor(() => expect(text()).toBe('iwpc|undefined'));
    stores.child.set(peer);
    await vi.waitFor(() => expect(text()).toBe('iwpc|connected'));
    // The DOM is updated in batches and the reconnect is fast, so the text
    // in between is read right after each change of the store.
    const rendered: (string | null | undefined)[] = [];
    const stop = stores.childState.subscribe(() => {
      flushSync();
      rendered.push(text());
    });
    pair.reload();
    await vi.waitFor(() =>
      expect(rendered).toEqual([
        'iwpc|connected',
        'iwpc|reconnecting',
        'iwpc|connected'
      ])
    );
    stop();
    await unmount(app);
    pair.parent.close();
    pair.child.close();
  });
});
