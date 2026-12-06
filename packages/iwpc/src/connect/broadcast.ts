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
};

export function connectionClaim(
  host: Window,
  channel: string,
  connectionId: string
): ConnectionClaim {
  const locks = (host.navigator as { locks?: Locks } | undefined)?.locks;
  const name = `iwpc-connection:${handshakeChannelName(channel, connectionId)}`;
  let release: (() => void) | undefined;
  return {
    take() {
      if (locks === undefined) return Promise.resolve(true);
      if (release !== undefined) return Promise.resolve(true);
      return new Promise<boolean>((resolve, reject) => {
        locks
          .request(name, { ifAvailable: true }, (lock) => {
            if (lock === null) {
              resolve(false);
              return undefined;
            }
            // Held until release() settles this promise.
            const held = new Promise<void>((done) => {
              release = done;
            });
            resolve(true);
            return held;
          })
          .catch(reject);
      });
    },
    release() {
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
  const handshake = new BroadcastChannel(
    handshakeChannelName(channel, connectionId)
  );
  let listener: ((event: MessageEvent) => void) | undefined;
  return {
    start(deliver) {
      listener = (event) => {
        const data: unknown = event.data;
        if (looksLikeJsonRpc(data)) deliver(data);
      };
      handshake.addEventListener('message', listener);
    },
    createSession(connectId) {
      return broadcastChannelTransport(
        sessionChannelName(channel, connectionId, connectId)
      );
    },
    post(message: JsonRpcMessage) {
      handshake.postMessage(message);
    },
    close() {
      if (listener !== undefined)
        handshake.removeEventListener('message', listener);
      listener = undefined;
      handshake.close();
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
  const handshake = new BroadcastChannel(
    handshakeChannelName(channel, connectionId)
  );
  const prepared = new Map<string, Buffered>();
  let listener: ((event: MessageEvent) => void) | undefined;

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
      listener = (event) => {
        const data: unknown = event.data;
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
      };
      handshake.addEventListener('message', listener);
    },
    post(message: JsonRpcMessage) {
      if (
        'method' in message &&
        message.method === ReservedMethod.Connect &&
        'id' in message
      ) {
        prepare(String(message.id));
      }
      handshake.postMessage(message);
    },
    close() {
      if (listener !== undefined)
        handshake.removeEventListener('message', listener);
      listener = undefined;
      handshake.close();
      for (const buffered of prepared.values()) {
        if (!buffered.opened) buffered.transport.close();
      }
      prepared.clear();
    }
  };
}

interface Buffered {
  readonly transport: Transport;
  /** What the peer gets: delivers what was buffered to its first listener. */
  readonly view: Transport;
  opened: boolean;
}

function buffer(transport: Transport): Buffered {
  let queued: unknown[] | null = [];
  const listeners = new Set<(data: unknown) => void>();
  transport.onMessage((data) => {
    if (queued !== null) {
      queued.push(data);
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
