/**
 * Web Lock liveness for the window tree (layer 2 of #73). Each page holds
 * a Web Lock of its own for as long as it lives, and tells the other end
 * of each tree edge its name (in `link` and `hello`). The other end waits
 * for that lock: the browser grants it when the page ends (close, reload,
 * navigation, a Chromium crash), within about 20 ms
 * (`browser/platform.spec.ts`). That is how a child notices its parent's
 * end when the goodbye is lost, without a heartbeat.
 *
 * The grant can overtake what the page posted as it ended (its goodbye,
 * the `closed` it reported): the lock and the messages travel apart. The
 * session ends only `LOCK_GRACE` ms after the grant, so those are read
 * first; by then a goodbye has usually ended the session already, and the
 * late notice finds it over and does nothing.
 *
 * Locks are shared only inside one origin and storage partition. A waiter
 * starts only if it sees the lock held (`navigator.locks.query()`): a name
 * held in another lock manager is not, and a waiter there would be granted
 * at once. Where locks are missing (an insecure context, or another
 * origin), nothing is watched and the other signals remain: the goodbye,
 * the closed-window watch, the heartbeat and the handshake timeout.
 */
import { createEpoch } from '../wire';

interface LockInfo {
  readonly name?: string | undefined;
}

interface Locks {
  request(
    name: string,
    options: { signal?: AbortSignal; ifAvailable?: boolean },
    callback: (lock: unknown) => unknown
  ): Promise<unknown>;
  query?(): Promise<{ held?: readonly LockInfo[] | undefined }>;
}

/** Every page lock's name starts with this; others are not waited for. */
export const PAGE_LOCK_PREFIX = 'iwpc:page:';
const MAX_NAME_LENGTH = 100;
/** How long a granted page lock waits for the page's last messages. */
export const LOCK_GRACE = 500;

function locksOf(host: Window): Locks | undefined {
  try {
    const locks = (host.navigator as { locks?: Locks } | undefined)?.locks;
    return typeof locks?.request === 'function' ? locks : undefined;
  } catch {
    return undefined;
  }
}

/** A page lock name another page sent, or undefined if it is not one. */
export function pageLockName(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.startsWith(PAGE_LOCK_PREFIX) &&
    value.length <= MAX_NAME_LENGTH
    ? value
    : undefined;
}

/**
 * This page's lock. `name` is set only while it is held; `onHeld` hears
 * each new name once it is (the grant is asynchronous: a session linked
 * before it learns the name later). `release()` lets it go (the
 * back/forward cache, `dispose()`); `take()` takes a new one, so that a
 * waiter for the old name is never confused with the new page. A lock
 * taken away (`steal`) is not this page's any more: its name is dropped
 * and a new one taken.
 */
export class PageLock {
  readonly #locks: Locks | undefined;
  #name: string | undefined;
  #wanted: string | undefined;
  #release: (() => void) | undefined;
  readonly #listeners = new Set<(name: string) => void>();

  constructor(host: Window) {
    this.#locks = locksOf(host);
    this.take();
  }

  get name(): string | undefined {
    return this.#name;
  }

  /** Hears each name once it is held; returns an unsubscribe function. */
  onHeld(listener: (name: string) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  take(): void {
    const locks = this.#locks;
    if (locks === undefined || this.#wanted !== undefined) return;
    const name = `${PAGE_LOCK_PREFIX}${createEpoch()}`;
    this.#wanted = name;
    locks
      .request(name, {}, () => {
        if (this.#wanted !== name) return undefined;
        return new Promise<void>((release) => {
          this.#name = name;
          this.#release = release;
          for (const listener of [...this.#listeners]) listener(name);
        });
      })
      .catch(() => {
        if (this.#wanted !== name) return;
        // Refused, or taken away after the grant.
        const held = this.#name === name;
        this.#wanted = undefined;
        if (held) {
          this.#name = undefined;
          this.#release = undefined;
          this.take();
        }
      });
  }

  release(): void {
    this.#wanted = undefined;
    this.#name = undefined;
    const release = this.#release;
    this.#release = undefined;
    release?.();
  }
}

/**
 * Calls `onEnded` once, `grace` ms after the page holding the lock `name`
 * ended. Does nothing if this page cannot see that lock held. Returns a
 * stop function.
 */
export function watchPageLock(
  host: Window,
  name: string,
  onEnded: () => void,
  grace: number = LOCK_GRACE
): () => void {
  const locks = locksOf(host);
  if (locks?.query === undefined) return () => {};
  const controller = new AbortController();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  locks.query().then(
    (snapshot) => {
      if (stopped) return;
      const held = (snapshot.held ?? []).some((lock) => lock.name === name);
      if (!held) return;
      locks
        .request(name, { signal: controller.signal }, () => {
          if (stopped) return undefined;
          timer = setTimeout(() => {
            if (stopped) return;
            stopped = true;
            onEnded();
          }, grace);
          return undefined;
        })
        .catch(() => {});
    },
    () => {}
  );
  return () => {
    stopped = true;
    clearTimeout(timer);
    controller.abort();
  };
}

/** The lock a page holds while it shows a window (`iwpc:window:<id>`). */
export const WINDOW_LOCK_PREFIX = 'iwpc:window:';

/**
 * A page that takes a window's id over holds `iwpc:window:<id>` while it
 * shows the window, and lets it go at every `pagehide` (so the window's
 * next page, or the same page back from the cache, can take it). A page
 * that cannot get it within a grace is a copy of the window (a duplicated
 * tab, a popup with a copy of the storage, a cloned frame), whatever its
 * storage says (`identity.ts`). Without Web Locks every page is taken at
 * its word.
 */
export class WindowLock {
  readonly #locks: Locks | undefined;
  #wanted: object | undefined;
  #abort: AbortController | undefined;
  #release: (() => void) | undefined;

  constructor(host: Window) {
    this.#locks = locksOf(host);
  }

  /**
   * Waits up to `grace` ms for the lock of `windowId` (the previous page's
   * release may land after this page asks). `answer(true)`: this page
   * holds it (or there are no locks); `answer(false)`: another live page
   * does. Called once.
   */
  hold(windowId: string, grace: number, answer: (ours: boolean) => void): void {
    const locks = this.#locks;
    this.release();
    if (locks === undefined) {
      answer(true);
      return;
    }
    const name = `${WINDOW_LOCK_PREFIX}${windowId}`;
    // This request, not its name: an abandoned request for the same name
    // may still be granted later (#92 final review, F1).
    const request = {};
    const controller = new AbortController();
    this.#wanted = request;
    this.#abort = controller;
    let answered = false;
    const reply = (ours: boolean): void => {
      if (answered) return;
      answered = true;
      clearTimeout(timer);
      answer(ours);
    };
    const timer = setTimeout(() => {
      if (this.#wanted !== request) return;
      this.#wanted = undefined;
      this.#abort = undefined;
      controller.abort();
      reply(false);
    }, grace);
    locks
      .request(name, { signal: controller.signal }, () => {
        // Granted after it was given up: let it go at once.
        if (this.#wanted !== request) return undefined;
        reply(true);
        return new Promise<void>((release) => {
          this.#release = release;
        });
      })
      .catch(() => {
        if (this.#wanted !== request) return;
        this.#wanted = undefined;
        this.#abort = undefined;
        if (answered) {
          // Taken away after the grant: not this page's any more.
          this.#release = undefined;
          return;
        }
        // No lock manager to ask: taken at its word.
        reply(true);
      });
  }

  /**
   * Lets the lock go, and gives up a request still waiting: its answer
   * never comes (the caller asks again).
   */
  release(): void {
    this.#wanted = undefined;
    this.#abort?.abort();
    this.#abort = undefined;
    const release = this.#release;
    this.#release = undefined;
    release?.();
  }

  /** The window ids whose lock some page holds; `undefined` without locks. */
  async heldIds(): Promise<Set<string> | undefined> {
    const locks = this.#locks;
    if (locks?.query === undefined) return undefined;
    try {
      const snapshot = await locks.query();
      const ids = new Set<string>();
      for (const lock of snapshot.held ?? []) {
        const name = lock.name;
        if (name?.startsWith(WINDOW_LOCK_PREFIX) === true)
          ids.add(name.slice(WINDOW_LOCK_PREFIX.length));
      }
      return ids;
    } catch {
      return undefined;
    }
  }
}
