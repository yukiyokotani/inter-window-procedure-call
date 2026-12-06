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
 * This page's lock. `name` is set only while it is held. `release()` lets
 * it go (the back/forward cache, `dispose()`); `take()` takes a new one, so
 * that a waiter for the old name is never confused with the new page.
 */
export class PageLock {
  readonly #locks: Locks | undefined;
  #name: string | undefined;
  #wanted: string | undefined;
  #release: (() => void) | undefined;

  constructor(host: Window) {
    this.#locks = locksOf(host);
    this.take();
  }

  get name(): string | undefined {
    return this.#name;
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
        });
      })
      .catch(() => {
        if (this.#wanted === name) this.#wanted = undefined;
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
 * Finding 5 of the #92 review: a page that took a window's id over holds
 * `iwpc:window:<id>` while it shows the window, and lets it go at every
 * `pagehide` (so the window's next page, or the same page back from the
 * cache, can take it). A page that finds it held is a copy of the window
 * (a duplicated tab, a popup with a copy of the storage), whatever its
 * storage says: it takes a new id. Without Web Locks every page is taken
 * at its word.
 */
export class WindowLock {
  readonly #locks: Locks | undefined;
  #wanted: string | undefined;
  #release: (() => void) | undefined;

  constructor(host: Window) {
    this.#locks = locksOf(host);
  }

  /**
   * Takes the lock of `windowId` if it is free. `answer(true)`: this page
   * holds it (or there are no locks); `answer(false)`: another live page
   * does. Called once, at once when there are no locks.
   */
  hold(windowId: string, answer: (ours: boolean) => void): void {
    const locks = this.#locks;
    this.release();
    if (locks === undefined) {
      answer(true);
      return;
    }
    const name = `${WINDOW_LOCK_PREFIX}${windowId}`;
    this.#wanted = name;
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (this.#wanted !== name) return undefined;
        if (lock === null) {
          this.#wanted = undefined;
          answer(false);
          return undefined;
        }
        answer(true);
        return new Promise<void>((release) => {
          this.#release = release;
        });
      })
      .catch(() => {
        if (this.#wanted !== name) return;
        this.#wanted = undefined;
        answer(true);
      });
  }

  release(): void {
    this.#wanted = undefined;
    const release = this.#release;
    this.#release = undefined;
    release?.();
  }
}
