/**
 * #82, finding 6: the Web Lock a `noopener` child takes (#39) is taken
 * asynchronously; the page may be disposed or frozen meanwhile. Nothing may
 * keep the lock after that, and no peer may start or resume in a frozen
 * page.
 */
import { afterEach, describe, expect, it } from 'vitest';

import { defineContract } from './contract';
import { IwpcDisposedError } from './errors';
import { createIwpc } from './iwpc';
import type { Iwpc } from './iwpc';
import { PAGE_LOCK_PREFIX, WINDOW_LOCK_PREFIX } from './tree/lock';

const parentApi = defineContract({});

/** A LockManager whose grants the test hands out one by one. */
function slowLocks() {
  const held = new Set<string>();
  const queue: (() => void)[] = [];
  let requests = 0;
  const locks = {
    request(
      name: string,
      _options: { ifAvailable: boolean },
      callback: (lock: unknown) => Promise<void> | undefined
    ): Promise<unknown> {
      // The window tree's page lock (layer 2) is not what these tests are
      // about: it is never granted here.
      if (name.startsWith(PAGE_LOCK_PREFIX)) return new Promise(() => {});
      // Nor the lock of the window's id (finding 5): granted at once.
      if (name.startsWith(WINDOW_LOCK_PREFIX)) {
        void callback({ name });
        return new Promise(() => {});
      }
      requests += 1;
      return new Promise((resolve) => {
        queue.push(() => {
          if (held.has(name)) {
            resolve(callback(null));
            return;
          }
          held.add(name);
          const done = callback({ name });
          void Promise.resolve(done).finally(() => {
            held.delete(name);
            resolve(undefined);
          });
        });
      });
    }
  };
  return {
    locks,
    held,
    requests: () => requests,
    /** Grants the oldest waiting request and lets its callbacks run. */
    async grant() {
      queue.shift()?.();
      for (let i = 0; i < 10; i++) await Promise.resolve();
    }
  };
}

function noopenerChild(locks: ReturnType<typeof slowLocks>['locks']) {
  const listeners = new Map<string, Set<(event: Event) => void>>();
  const host = {
    origin: 'https://app.test',
    location: {
      href: `https://app.test/child?__iwpc=${crypto.randomUUID()}`,
      origin: 'https://app.test'
    },
    opener: null,
    navigator: { locks },
    addEventListener(type: string, listener: (event: Event) => void) {
      let set = listeners.get(type);
      if (set === undefined) listeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void) {
      listeners.get(type)?.delete(listener);
    },
    dispatch(type: string, persisted: boolean) {
      const event = Object.assign(new Event(type), { persisted });
      for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
    }
  };
  (host as unknown as { parent: unknown }).parent = host;
  return host;
}

let instances: Iwpc[] = [];
afterEach(() => {
  for (const iwpc of instances) iwpc.dispose();
  instances = [];
});

describe('#82 finding 6: the noopener connection lock', () => {
  it('dispose while the lock is being taken: the lock is let go once granted', async () => {
    const l = slowLocks();
    const host = noopenerChild(l.locks);
    const iwpc = createIwpc(host as unknown as Window);
    instances.push(iwpc);
    const peer = iwpc.parent({ remote: parentApi });
    const rejected = expect(peer).rejects.toBeInstanceOf(IwpcDisposedError);
    iwpc.dispose();
    await l.grant();
    await rejected;
    expect(l.held.size).toBe(0);
  });

  it('a freeze while the lock is being taken: nothing starts until the page is back', async () => {
    const l = slowLocks();
    const host = noopenerChild(l.locks);
    const iwpc = createIwpc(host as unknown as Window);
    instances.push(iwpc);
    void iwpc.parent({ remote: parentApi }).catch(() => {});
    host.dispatch('pagehide', true);
    await l.grant();
    // Granted while frozen: given back at once.
    expect(l.held.size).toBe(0);
    host.dispatch('pageshow', true);
    expect(l.requests()).toBe(2);
    await l.grant();
    expect(l.held.size).toBe(1);
    iwpc.dispose();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(l.held.size).toBe(0);
  });

  it('a resume whose lock is granted after a dispose leaves the lock free', async () => {
    const l = slowLocks();
    const host = noopenerChild(l.locks);
    const iwpc = createIwpc(host as unknown as Window);
    instances.push(iwpc);
    void iwpc.parent({ remote: parentApi }).catch(() => {});
    await l.grant();
    expect(l.held.size).toBe(1);
    host.dispatch('pagehide', true);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(l.held.size).toBe(0);
    host.dispatch('pageshow', true);
    iwpc.dispose();
    await l.grant();
    expect(l.held.size).toBe(0);
  });

  it('freeze, restore, freeze while the lock is pending: one request, let go once granted', async () => {
    const l = slowLocks();
    const host = noopenerChild(l.locks);
    const iwpc = createIwpc(host as unknown as Window);
    instances.push(iwpc);
    void iwpc.parent({ remote: parentApi }).catch(() => {});
    await l.grant();
    host.dispatch('pagehide', true);
    for (let i = 0; i < 10; i++) await Promise.resolve();
    host.dispatch('pageshow', true);
    host.dispatch('pagehide', true);
    host.dispatch('pageshow', true);
    // The second resume shares the pending request instead of failing on
    // the first one's lock.
    expect(l.requests()).toBe(2);
    await l.grant();
    expect(l.held.size).toBe(1);
  });
});
