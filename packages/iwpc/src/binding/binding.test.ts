import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  CONNECTING,
  constantSource,
  createHostIwpc,
  parentSource,
  peerStateSource
} from '.';
import { IwpcHandshakeError } from '../errors';
import { createIwpc } from '../iwpc';
import type { Iwpc } from '../iwpc';
import type { Peer } from '../peer';
import {
  fakePeer,
  isDisposed,
  openNoopenerParent,
  parentApi,
  pendingParent,
  reloadablePeer,
  tick
} from '../test-helpers/binding';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('constantSource', () => {
  it('holds its value and never announces a change', () => {
    const source = constantSource(1);
    const onChange = vi.fn();
    const off = source.subscribe(onChange);
    expect(source.get()).toBe(1);
    off();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('createHostIwpc', () => {
  it('serves from the given host, or from the global window', () => {
    const added = vi.spyOn(window, 'addEventListener');
    const iwpc = createHostIwpc();
    expect(added).toHaveBeenCalledWith('pagehide', expect.any(Function));
    iwpc.dispose();
    expect(isDisposed(iwpc)).toBe(true);

    const addEventListener = vi.fn();
    const host = {
      location: new URL('https://app.test/'),
      addEventListener,
      removeEventListener: vi.fn()
    } as unknown as Window;
    createHostIwpc({ host }).dispose();
    expect(addEventListener).toHaveBeenCalledWith(
      'pagehide',
      expect.any(Function)
    );
  });
});

describe('peerStateSource', () => {
  it('reads the state and announces every change until unsubscribed', () => {
    const fake = fakePeer('connecting');
    const source = peerStateSource(fake.peer);
    const seen: string[] = [];
    const off = source.subscribe(() => seen.push(source.get()));
    expect(source.get()).toBe('connecting');
    fake.set('connected');
    fake.set('reconnecting');
    expect(seen).toEqual(['connected', 'reconnecting']);
    off();
    expect(fake.listeners.size).toBe(0);
    fake.set('closed');
    expect(seen).toEqual(['connected', 'reconnecting']);
  });

  it('follows a real peer across a reload of the other window', async () => {
    const { peer, pair } = await reloadablePeer();
    const source = peerStateSource(peer);
    const seen: string[] = [];
    source.subscribe(() => seen.push(source.get()));
    expect(source.get()).toBe('connected');
    pair.reload();
    await vi.waitFor(() => expect(seen).toEqual(['reconnecting', 'connected']));
    pair.parent.close();
    pair.child.close();
  });
});

describe('parentSource', () => {
  it('is CONNECTING and calls nothing until it has a subscriber', () => {
    const parent = vi.fn(() => new Promise<Peer<typeof parentApi>>(() => {}));
    const source = parentSource(
      { parent: parent as unknown as Iwpc['parent'] },
      { remote: parentApi }
    );
    expect(source.get()).toBe(CONNECTING);
    expect(parent).not.toHaveBeenCalled();
    const off = source.subscribe(() => {});
    source.subscribe(() => {})();
    expect(parent).toHaveBeenCalledTimes(1);
    off();
  });

  it('connects, follows the peer and keeps one snapshot per change', async () => {
    const { parentIwpc, host, child } = openNoopenerParent();
    const iwpc = createIwpc(host);
    const source = parentSource(iwpc, { remote: parentApi });
    const onChange = vi.fn();
    const off = source.subscribe(onChange);
    await vi.waitFor(() => expect(source.get().state).toBe('connected'), {
      timeout: 3000
    });
    const snapshot = source.get();
    expect(source.get()).toBe(snapshot);
    expect(snapshot.error).toBeNull();
    await expect(snapshot.peer?.call.hello()).resolves.toBe('hi');

    // The connection belongs to the instance: unsubscribing keeps it.
    off();
    await tick(20);
    expect((await child).state).toBe('connected');
    expect(snapshot.peer?.state).toBe('connected');

    // Subscribing again finds the same peer.
    const again = source.subscribe(() => {});
    await tick();
    expect(source.get().peer).toBe(snapshot.peer);

    iwpc.dispose();
    await vi.waitFor(() => expect(source.get().state).toBe('closed'));
    expect(source.get().peer).toBe(snapshot.peer);
    again();
    parentIwpc.dispose();
  });

  it('reports a failed handshake as `error` with state closed', async () => {
    // happy-dom: no opener, no parent frame, no channel in the URL.
    const iwpc = createIwpc(window);
    const source = parentSource(iwpc, { remote: parentApi });
    const off = source.subscribe(() => {});
    await vi.waitFor(() => expect(source.get().error).not.toBeNull());
    expect(source.get()).toMatchObject({ peer: null, state: 'closed' });
    expect(source.get().error).toBeInstanceOf(IwpcHandshakeError);
    off();
    iwpc.dispose();
  });

  it('ignores an answer that arrives after the last unsubscribe', async () => {
    let resolve: (peer: Peer<typeof parentApi>) => void = () => {};
    const parent = vi.fn(
      () => new Promise<Peer<typeof parentApi>>((r) => (resolve = r))
    );
    const source = parentSource(
      { parent: parent as unknown as Iwpc['parent'] },
      { remote: parentApi }
    );
    const onChange = vi.fn();
    source.subscribe(onChange)();
    const fake = fakePeer('connected');
    resolve(fake.peer as unknown as Peer<typeof parentApi>);
    await tick();
    expect(onChange).not.toHaveBeenCalled();
    expect(source.get()).toBe(CONNECTING);
    expect(fake.listeners.size).toBe(0);
  });

  // Review of #77: the listener that unsubscribes when it sees the peer.
  it('a listener that unsubscribes when the peer arrives leaves nothing on the peer', async () => {
    const pending = pendingParent();
    const source = parentSource(pending.iwpc, { remote: parentApi });
    const off = source.subscribe(() => {
      if (source.get().peer !== null) off();
    });
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    expect(source.get().peer).toBe(fake.peer);
    expect(fake.listeners.size).toBe(0);

    // A second subscription listens once.
    const again = source.subscribe(() => {});
    pending.calls[1]?.resolve(fake.peer);
    await tick();
    expect(fake.listeners.size).toBe(1);
    again();
    expect(fake.listeners.size).toBe(0);
  });

  // Review of #80: what the peer did while nobody listened.
  it('a snapshot read or subscribed to later shows the state the peer has then', async () => {
    const pending = pendingParent();
    const source = parentSource(pending.iwpc, { remote: parentApi });
    const off = source.subscribe(() => {});
    const fake = fakePeer('connected');
    pending.calls[0]?.resolve(fake.peer);
    await tick();
    off();
    const before = source.get();
    expect(before).toMatchObject({ peer: fake.peer, state: 'connected' });
    expect(source.get()).toBe(before);

    fake.set('closed');
    expect(source.get()).toEqual({
      peer: fake.peer,
      state: 'closed',
      error: null
    });
    expect(source.get()).toBe(source.get());

    // A new subscriber starts from that, and then follows the new attempt.
    const seen: string[] = [];
    const again = source.subscribe(() => seen.push(source.get().state));
    expect(source.get().state).toBe('closed');
    const next = fakePeer('connected');
    pending.calls[1]?.resolve(next.peer);
    await tick();
    expect(source.get()).toMatchObject({ peer: next.peer, state: 'connected' });
    expect(seen).toEqual(['connected']);
    again();
  });
});
