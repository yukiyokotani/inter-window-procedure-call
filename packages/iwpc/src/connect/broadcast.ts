import { broadcastChannelTransport } from '../transport';
import type { Transport } from '../transport';
import type { JsonRpcId, JsonRpcMessage } from '../wire';
import { ReservedMethod } from '../wire';
import { looksLikeJsonRpc } from './filter';
import type { Handshake } from './types';

/**
 * The `noopener` handshake over `BroadcastChannel` (same origin only). The
 * parent puts a fresh connection id in the child's URL (`__iwpc`); both
 * sides open the handshake channel `<channel>:<connectionId>`, which carries
 * only `$/connect` and its results. Every accepted `$/connect` gets its own
 * session channel `<channel>:<connectionId>:<$/connect id>` (R1), so traffic
 * of an earlier page load can never reach a later session.
 */

/** The query parameter that carries the connection id. */
export const CONNECTION_PARAM = '__iwpc';

export function handshakeChannelName(
  channel: string,
  connectionId: string
): string {
  return `${channel}:${connectionId}`;
}

export function sessionChannelName(
  channel: string,
  connectionId: string,
  connectId: JsonRpcId
): string {
  return `${channel}:${connectionId}:${String(connectId)}`;
}

/**
 * One live child page per `noopener` connection (#39). A duplicated tab, or
 * the child's URL pasted into another tab, has the same connection id: both
 * pages would take the session from each other for as long as both are open
 * (each sees the other's `$/connect` result on the shared handshake channel
 * and heals, R7). The model assumes one live child page per connection; this
 * discharges it with a Web Lock named after the handshake channel, which
 * reaches exactly the pages that channel reaches (same origin, same browser
 * profile).
 */
export interface ConnectionClaim {
  /**
   * Takes the lock if no other page holds it. `false`: another page does.
   * Without Web Locks (an insecure context, an old browser) it is always
   * `true`, and nothing is enforced.
   */
  take(): Promise<boolean>;
  /** Lets it go (closed, or into the back/forward cache). */
  release(): void;
}

type Locks = {
  request(
    name: string,
    options: { ifAvailable: boolean },
    callback: (lock: unknown) => Promise<void> | undefined
  ): Promise<unknown>;
  query?(): Promise<{ held?: readonly { name?: string }[] }>;
};

/** The Web Lock a live `noopener` child page holds for its connection. */
export function connectionLockName(
  channel: string,
  connectionId: string
): string {
  return `iwpc-connection:${handshakeChannelName(channel, connectionId)}`;
}

export const LOCK_POLL_INTERVAL = 1_000;

/**
 * The `noopener` parent's view of its child page (#82, finding 8). It has
 * no window reference to poll, and a child that closed has nobody left to
 * reconnect, so without this the parent would wait in `reconnecting`
 * forever. A live child page holds its connection's Web Lock (see
 * `connectionClaim`); the lock goes when the page unloads, crashes or
 * enters the back/forward cache. While `active()` (the peer is
 * `reconnecting`), the parent polls the lock; free on every poll for
 * `grace` ms of one reconnect (a reload takes the lock again well within
 * that), it calls `onGone` once. `episode` names the current reconnect:
 * free polls of earlier ones do not count, or a run of quick reloads,
 * each seen free for one poll between its pages, would add up to a page
 * gone. Polls count, not the clock: a frozen or throttled parent
 * does not count the time it was not running. Without Web Locks it does
 * nothing. Returns a stop function.
 */
export function watchConnectionLock(
  host: Window,
  channel: string,
  connectionId: string,
  watch: {
    readonly active: () => boolean;
    /** Changes with every new reconnect. */
    readonly episode?: () => unknown;
    readonly grace: number;
    readonly onGone: () => void;
    readonly interval?: number;
  }
): () => void {
  const locks = (host.navigator as { locks?: Locks } | undefined)?.locks;
  if (locks?.query === undefined) return () => {};
  const name = connectionLockName(channel, connectionId);
  const interval = watch.interval ?? LOCK_POLL_INTERVAL;
  let stopped = false;
  let querying = false;
  let free = 0;
  let seen: unknown;
  const handle = setInterval(() => {
    if (!watch.active()) {
      free = 0;
      return;
    }
    if (querying) return;
    querying = true;
    locks.query!().then(
      (snapshot) => {
        querying = false;
        if (stopped) return;
        if (!watch.active()) {
          free = 0;
          return;
        }
        const episode = watch.episode?.();
        if (episode !== seen) {
          seen = episode;
          free = 0;
        }
        const held = (snapshot.held ?? []).some((lock) => lock.name === name);
        free = held ? 0 : free + interval;
        if (free < watch.grace) return;
        stop();
        watch.onGone();
      },
      () => {
        querying = false;
      }
    );
  }, interval);
  const stop = (): void => {
    stopped = true;
    clearInterval(handle);
  };
  return stop;
}

export function connectionClaim(
  host: Window,
  channel: string,
  connectionId: string
): ConnectionClaim {
  const locks = (host.navigator as { locks?: Locks } | undefined)?.locks;
  const name = connectionLockName(channel, connectionId);
  // idle -> pending (one request at a time) -> held -> idle. A release()
  // while the request is pending lets the lock go as soon as it is granted
  // (#82, finding 6): the page closed or froze in the meantime.
  let release: (() => void) | undefined;
  let pending: Promise<boolean> | undefined;
  let wanted = false;
  return {
    take() {
      if (locks === undefined) return Promise.resolve(true);
      if (release !== undefined) return Promise.resolve(true);
      wanted = true;
      if (pending !== undefined) return pending;
      // A LockManager may call back before `request` returns.
      let finished = false;
      const request = new Promise<boolean>((resolve, reject) => {
        locks
          .request(name, { ifAvailable: true }, (lock) => {
            finished = true;
            pending = undefined;
            if (lock === null) {
              resolve(false);
              return undefined;
            }
            if (!wanted) {
              // Released while pending: give the lock back at once.
              resolve(true);
              return undefined;
            }
            // Held until release() settles this promise.
            const held = new Promise<void>((done) => {
              release = done;
            });
            resolve(true);
            return held;
          })
          .catch((error: unknown) => {
            finished = true;
            pending = undefined;
            reject(error);
          });
      });
      if (!finished) pending = request;
      return request;
    },
    release() {
      wanted = false;
      const done = release;
      release = undefined;
      done?.();
    }
  };
}

export function parentBroadcastHandshake(
  channel: string,
  connectionId: string
): Handshake {
  const handshake = reopenable(handshakeChannelName(channel, connectionId));
  return {
    start(deliver) {
      handshake.listen((data) => {
        if (looksLikeJsonRpc(data)) deliver(data);
      });
    },
    createSession(connectId) {
      return broadcastChannelTransport(
        sessionChannelName(channel, connectionId, connectId)
      );
    },
    post(message: JsonRpcMessage) {
      handshake.post(message);
    },
    close() {
      handshake.close();
    },
    suspend() {
      handshake.suspend();
    },
    resume() {
      handshake.resume();
    }
  };
}

/**
 * The handshake `BroadcastChannel`, closed while the page is in the
 * back/forward cache and opened again when it is back (#82, finding 10). An
 * open channel keeps a page out of that cache in some browsers, and a
 * message on it (the child's next `$/connect`) evicts the page in others.
 * Nothing posted while it is closed is delivered later: a frozen page
 * hears nothing, as the model's `Suspend` says.
 */
function reopenable(name: string) {
  let current: BroadcastChannel | null = new BroadcastChannel(name);
  let listener: ((event: MessageEvent) => void) | undefined;
  let closed = false;
  return {
    listen(deliver: (data: unknown) => void) {
      listener = (event) => deliver(event.data);
      current?.addEventListener('message', listener);
    },
    post(message: unknown) {
      current?.postMessage(message);
    },
    suspend() {
      if (current === null) return;
      if (listener !== undefined)
        current.removeEventListener('message', listener);
      current.close();
      current = null;
    },
    resume() {
      if (closed || current !== null) return;
      current = new BroadcastChannel(name);
      if (listener !== undefined) current.addEventListener('message', listener);
    },
    close() {
      closed = true;
      if (current !== null && listener !== undefined)
        current.removeEventListener('message', listener);
      listener = undefined;
      current?.close();
      current = null;
    }
  };
}

/**
 * Child side. A `BroadcastChannel` only receives what is posted after it
 * exists, and the parent may send on the session channel as soon as it has
 * replied. So the child opens the session channel for an attempt when it
 * first posts that attempt's `$/connect` (it knows the name: the id is its
 * own), keeps what arrives there until the peer opens it, and closes the
 * channels of attempts that were never opened. Closing a `BroadcastChannel`
 * tells nobody, so this is not the "close an offered transport" that shell
 * obligation 5 forbids.
 */
export function childBroadcastHandshake(
  channel: string,
  connectionId: string
): Handshake {
  const handshake = reopenable(handshakeChannelName(channel, connectionId));
  const prepared = new Map<string, Buffered>();
  const dropUnopened = (): void => {
    for (const buffered of prepared.values()) {
      if (!buffered.opened) buffered.transport.close();
    }
    prepared.clear();
  };

  const prepare = (id: string): void => {
    if (prepared.has(id)) return;
    // A new attempt: the session channels of earlier attempts were never
    // opened (or were opened and handed over already) and are not needed.
    for (const [old, buffered] of prepared) {
      if (!buffered.opened) buffered.transport.close();
      prepared.delete(old);
    }
    prepared.set(
      id,
      buffer(
        broadcastChannelTransport(sessionChannelName(channel, connectionId, id))
      )
    );
  };

  return {
    start(deliver) {
      handshake.listen((data) => {
        if (!looksLikeJsonRpc(data)) return;
        const id = readId(data);
        const buffered = id === undefined ? undefined : prepared.get(id);
        deliver(
          data,
          buffered === undefined || buffered.opened
            ? undefined
            : {
                open: () => {
                  buffered.opened = true;
                  return buffered.view;
                }
              }
        );
      });
    },
    post(message: JsonRpcMessage) {
      if (
        'method' in message &&
        message.method === ReservedMethod.Connect &&
        'id' in message
      ) {
        prepare(String(message.id));
      }
      handshake.post(message);
    },
    close() {
      handshake.close();
      dropUnopened();
    },
    suspend() {
      // The session channels of attempts not yet answered go too: the
      // attempt is posted again after `resume`, which prepares them anew.
      handshake.suspend();
      dropUnopened();
    },
    resume() {
      handshake.resume();
    }
  };
}

interface Buffered {
  readonly transport: Transport;
  /** What the peer gets: delivers what was buffered to its first listener. */
  readonly view: Transport;
  opened: boolean;
}

/**
 * Messages kept for a session channel the peer has not opened yet. The
 * parent sends nothing on a session before the child's `$/ready` (R20),
 * which follows the open, so a legitimate buffer stays empty; anything
 * past this bound is dropped (#82, finding 14).
 */
export const MAX_BUFFERED = 64;

function buffer(transport: Transport): Buffered {
  let queued: unknown[] | null = [];
  const listeners = new Set<(data: unknown) => void>();
  transport.onMessage((data) => {
    if (queued !== null) {
      if (queued.length < MAX_BUFFERED) queued.push(data);
      return;
    }
    for (const listener of [...listeners]) listener(data);
  });
  const view: Transport = {
    send: (message, transfer) => transport.send(message, transfer),
    onMessage(listener) {
      const entry = (data: unknown): void => listener(data);
      listeners.add(entry);
      if (queued !== null) {
        const pending = queued;
        queued = null;
        for (const data of pending) entry(data);
      }
      return () => {
        listeners.delete(entry);
      };
    },
    onClose: (listener) => transport.onClose(listener),
    close: () => transport.close(),
    get closed() {
      return transport.closed;
    }
  };
  return { transport, view, opened: false };
}

function readId(data: unknown): string | undefined {
  try {
    const id = (data as { id?: unknown }).id;
    return typeof id === 'string' || typeof id === 'number'
      ? String(id)
      : undefined;
  } catch {
    return undefined;
  }
}
