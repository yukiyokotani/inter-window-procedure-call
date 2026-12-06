import { createBusChannel } from './bus';
import type { Bus, BusChannel, BusContract } from './bus';
import {
  CONNECTION_PARAM,
  connectionClaim,
  childBroadcastHandshake,
  parentBroadcastHandshake,
  watchConnectionLock
} from './connect/broadcast';
import { watchClosed } from './connect/liveness';
import { transportHandshake } from './connect/transport';
import type { Handshake } from './connect/types';
import {
  OPAQUE_ORIGIN,
  checkOrigin,
  childWindowHandshake,
  parentWindowHandshake
} from './connect/window';
import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import {
  IwpcAbortError,
  IwpcDisposedError,
  IwpcHandshakeError
} from './errors';
import type { IwpcProtocolError } from './errors';
import { createPeer } from './peer';
import type { HeartbeatOptions, Peer, PeerHandle } from './peer';
import { checkDuration, checkHeartbeat } from './peer';
import type { Transport } from './transport';
import { createEpoch } from './wire';

/**
 * Contracts and implementations are typed as checked, but JavaScript callers
 * (or a cast) can pass any object. Run the checks of `defineContract` /
 * `implement` again before anything starts, so a malformed one fails here
 * and not on the first call or result (#60).
 */
function recheck(what: string, check: () => unknown): void {
  try {
    check();
  } catch (error) {
    throw new TypeError(`${what}: ${(error as Error).message}`, {
      cause: error
    });
  }
}

function checkRemote(remote: unknown, entry: string): void {
  recheck(`${entry}(): 'remote' is not a valid contract`, () =>
    defineContract(remote as never)
  );
}

/**
 * Everything about a connection's options that can be wrong, checked
 * before a window, a channel or a lock is opened (#82, finding 17).
 */
function checkConnection(
  connection: ConnectionOptions<ContractDefinition>,
  entry: string
): void {
  checkRemote(connection.remote, entry);
  checkDuration(connection.timeout, 'timeout');
  checkDuration(connection.handshakeTimeout, 'handshakeTimeout');
  checkHeartbeat(connection.heartbeat);
}

export interface IwpcOptions<
  S extends ContractDefinition = ContractDefinition
> {
  /**
   * What this window serves: one implementation for every peer of this
   * window (each handler learns the caller from `ctx.peer`). Without it,
   * every request is answered "method not found".
   */
  readonly serve?: Implementation<S> | undefined;
  /** Default call timeout in ms (per call: `{ timeout }`). Default 30 000. */
  readonly timeout?: number | undefined;
  /**
   * Default handshake timeout in ms (R4): how long the first connection may
   * take. A child that is reconnecting starts a new attempt each time it
   * passes (R19). Default 10 000.
   */
  readonly handshakeTimeout?: number | undefined;
  /** Inbound messages that were dropped, and why. */
  readonly onProtocolError?: ((error: IwpcProtocolError) => void) | undefined;
  /**
   * Requests each peer runs at once. A request beyond it is answered with
   * an error (`IwpcRemoteError` named `TooManyRequests` for the caller)
   * without running its handler. Default 10 000.
   */
  readonly maxConcurrentHandlers?: number | undefined;
}

export interface ConnectionOptions<R extends ContractDefinition> {
  /** The other window's contract: what `peer.call` / `peer.notify` offer. */
  readonly remote: R;
  /** Overrides `IwpcOptions.timeout` for this peer's calls. */
  readonly timeout?: number | undefined;
  /** Overrides `IwpcOptions.handshakeTimeout`. */
  readonly handshakeTimeout?: number | undefined;
  /**
   * `$/ping` every `interval` ms; the session is lost when no valid answer
   * came for `timeout` ms (counted from the session start and from the last
   * valid answer), so `timeout` must exceed `interval`. The side that gives
   * up tells the other (R18), so one side is enough. Off by default.
   */
  readonly heartbeat?: HeartbeatOptions | undefined;
  /** Aborting before the peer connects closes it; the promise rejects with `IwpcAbortError`. */
  readonly signal?: AbortSignal | undefined;
}

export interface OpenOptions<
  R extends ContractDefinition
> extends ConnectionOptions<R> {
  /** `window.open` target. Default `'_blank'`. */
  readonly target?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  /** More `window.open` features, e.g. `'left=0,top=0'`. */
  readonly features?: string | undefined;
  /**
   * Open with `noopener`: no window reference, so the handshake and the
   * session run over `BroadcastChannel` (same origin only), and the parent
   * learns that the child is gone only from `$/bye`, the heartbeat or call
   * timeouts. Default `false`.
   */
  readonly noopener?: boolean | undefined;
  /** `noopener` only: channel name prefix (the child must use the same). Default `'iwpc'`. */
  readonly channel?: string | undefined;
  /** The child's origin. Default: the origin of `url`. */
  readonly origin?: string | undefined;
}

export interface AttachOptions<
  R extends ContractDefinition
> extends ConnectionOptions<R> {
  /** The attached window's origin. Default: this window's origin. */
  readonly origin?: string | undefined;
  /**
   * The frame is sandboxed without `allow-same-origin`, so its pages have an
   * opaque origin (`'null'`) that no origin check can tell apart. Accepts
   * `$/connect` only from this frame with origin `'null'`, posts with
   * `targetOrigin` `'*'`, and serves only the first page that connects: a
   * page the frame navigates to later is ignored, and when the first page
   * leaves the peer closes (reason `bye`). Read the README's security notes
   * before using it. Not with `origin`. Default `false`.
   */
  readonly sandboxed?: boolean | undefined;
}

export interface ParentOptions<
  R extends ContractDefinition
> extends ConnectionOptions<R> {
  /** The parent's origin (`postMessage` `targetOrigin`). Default: this window's origin. */
  readonly origin?: string | undefined;
  /** `noopener` children: the parent's `channel`. Default `'iwpc'`. */
  readonly channel?: string | undefined;
  /**
   * `$/connect` attempts this connection may start, the first included.
   * After a lost session the child starts one attempt per `handshakeTimeout`
   * until the parent answers; with none left it closes (reason
   * `attemptsExhausted`). Bound it for a parent that may be gone without a
   * goodbye (a crash) and that the child cannot see close (`noopener`, an
   * iframe). Default: unlimited.
   */
  readonly maxAttempts?: number | undefined;
}

export interface ConnectOptions<
  R extends ContractDefinition
> extends ConnectionOptions<R> {
  /** Which end of `transport` this is: the child sends `$/connect`. */
  readonly role: 'parent' | 'child';
}

export interface Iwpc {
  /**
   * Opens `url` in a new window and connects to it. Call it from a user
   * gesture (it calls `window.open` synchronously). Resolves when the child
   * has connected; rejects with `IwpcHandshakeError` when it does not in
   * time, the window could not be opened, or it closed first.
   */
  open<R extends ContractDefinition>(
    url: string | URL,
    options: OpenOptions<R>
  ): Promise<Peer<R>>;
  /**
   * Connects to a window this page already has, typically
   * `iframe.contentWindow`. One peer per window: a second `attach()` or
   * `open()` of a window that has a live peer rejects with
   * `IwpcHandshakeError`.
   */
  attach<R extends ContractDefinition>(
    target: Window,
    options: AttachOptions<R>
  ): Promise<Peer<R>>;
  /**
   * Connects over a transport you provide (a worker port, …). One transport
   * carries one session: when it closes, the peer closes.
   */
  connect<R extends ContractDefinition>(
    transport: Transport,
    options: ConnectOptions<R>
  ): Promise<Peer<R>>;
  /**
   * In a window opened or embedded by an iwpc parent: connects to it
   * (`window.opener`, `window.parent`, or the `noopener` channel named in the
   * URL). Calling it again returns the same promise while that connection
   * is live; once its handshake failed or its peer closed (for instance
   * because the parent page reloaded), it connects anew.
   */
  parent<R extends ContractDefinition>(
    options: ParentOptions<R>
  ): Promise<Peer<R>>;
  /** A validated broadcast bus shared by every same-origin window that opens `name`. */
  bus<C extends BusContract>(name: string, contract: C): Bus<C>;
  /** Closes every peer (sending `$/bye`) and bus. Also done on `pagehide`. */
  dispose(): void;
}

/** A peer or bus of this instance, as the page lifecycle sees it. */
interface Live {
  close(): void;
  suspend(): void;
  resume(): void;
}

const DEFAULT_TIMEOUT = 30_000;
const DEFAULT_HANDSHAKE_TIMEOUT = 10_000;
const CONNECT_RETRY_INTERVAL = 100;
const DEFAULT_CHANNEL = 'iwpc';

/**
 * The entry point: one per window. `serve` is what this window offers to
 * every window it connects to.
 *
 * ```ts
 * const iwpc = createIwpc(window, { serve: implement(parentApi, handlers) });
 * const child = await iwpc.open('/child/', { remote: childApi });
 * await child.call.add({ a: 1, b: 2 });
 * ```
 */
export function createIwpc<S extends ContractDefinition = ContractDefinition>(
  host: Window,
  options: IwpcOptions<S> = {}
): Iwpc {
  // `implement()` checked the handlers against their contract (checked
  // again here for a hand-made object); from here on the peer only looks
  // them up by name.
  if (options.serve !== undefined) {
    const given: unknown = options.serve;
    recheck("createIwpc(): 'serve' is not a valid implementation", () => {
      if (typeof given !== 'object' || given === null) {
        throw new TypeError('expected the result of implement()');
      }
      const { contract, handlers } = given as {
        contract?: unknown;
        handlers?: unknown;
      };
      if (typeof handlers !== 'object' || handlers === null) {
        throw new TypeError('expected the result of implement()');
      }
      implement(contract as never, handlers as never);
    });
  }
  checkDuration(options.timeout, 'timeout');
  checkDuration(options.handshakeTimeout, 'handshakeTimeout');
  if (
    options.maxConcurrentHandlers !== undefined &&
    !(
      Number.isInteger(options.maxConcurrentHandlers) &&
      options.maxConcurrentHandlers >= 1
    )
  ) {
    throw new RangeError(
      `'maxConcurrentHandlers' must be a whole number of at least 1, got ${String(options.maxConcurrentHandlers)}`
    );
  }
  const serve = options.serve as Implementation<ContractDefinition> | undefined;
  const live = new Set<Live>();
  let disposed = false;
  /** The connection to this page's parent: the latest `parent()` call's. */
  let parentEntry: ParentEntry | undefined;
  /** Windows with a live parent-side peer of this instance (one each). */
  const attached = new Set<Window>();
  /** The open bus channels, by name (one each). */
  const buses = new Map<string, { channel: BusChannel; item: Live }>();

  // Obligation 7. A page that goes into the back/forward cache
  // (`persisted`) is suspended, not disposed, and resumed when it comes
  // back (R13): the instance and its peers stay usable. Any other
  // `pagehide` is the end of this page (the model's reload): dispose.
  const onPageHide = (event: PageTransitionEvent): void => {
    if (event.persisted) {
      for (const item of [...live]) item.suspend();
    } else {
      dispose();
    }
  };
  const onPageShow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    for (const item of [...live]) item.resume();
  };
  host.addEventListener('pagehide', onPageHide);
  host.addEventListener('pageshow', onPageShow);

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    host.removeEventListener('pagehide', onPageHide);
    host.removeEventListener('pageshow', onPageShow);
    // On `pagehide` this is the model's reload: `$/bye` when connected.
    for (const item of [...live]) item.close();
    live.clear();
  }

  function start<R extends ContractDefinition>(
    role: 'parent' | 'child',
    handshake: Handshake,
    connection: ConnectionOptions<R>,
    extra: {
      readonly maxAttempts?: number;
      readonly watch?: (handle: PeerHandle<R>) => () => void;
      /** Called once when the peer closes (or never starts). */
      readonly onClosed?: () => void;
      /** Parent: serve only the first child page (R14). */
      readonly pin?: boolean;
      /** One session only (`connect()`): its end closes the peer. */
      readonly singleSession?: boolean;
      /** Gets the peer's handle as soon as it exists. */
      readonly onHandle?: (handle: PeerHandle<R>) => void;
      /** Runs after the peer is suspended (back/forward cache). */
      readonly afterSuspend?: () => void;
      /** Runs before the peer resumes; `false` closes it instead. */
      readonly beforeResume?: () => Promise<boolean>;
    } = {}
  ): Promise<Peer<R>> {
    if (disposed) {
      handshake.close();
      extra.onClosed?.();
      return Promise.reject(
        new IwpcDisposedError('This iwpc instance was disposed')
      );
    }
    const signal = connection.signal;
    if (signal?.aborted === true) {
      handshake.close();
      extra.onClosed?.();
      return Promise.reject(new IwpcAbortError('connect', signal.reason));
    }
    let handle: PeerHandle<R>;
    try {
      handle = createPeer({
        role,
        remote: connection.remote,
        handshake,
        serve,
        timeout: connection.timeout ?? options.timeout ?? DEFAULT_TIMEOUT,
        handshakeTimeout:
          connection.handshakeTimeout ??
          options.handshakeTimeout ??
          DEFAULT_HANDSHAKE_TIMEOUT,
        connectRetryInterval: CONNECT_RETRY_INTERVAL,
        maxAttempts: extra.maxAttempts,
        pin: extra.pin,
        singleSession: extra.singleSession,
        maxConcurrentHandlers: options.maxConcurrentHandlers,
        heartbeat: connection.heartbeat,
        onProtocolError: options.onProtocolError
      });
    } catch (error) {
      // Nothing was started: give back what the caller opened for it.
      handshake.close();
      extra.onClosed?.();
      return Promise.reject(error);
    }
    extra.onHandle?.(handle);
    const stopWatch = extra.watch?.(handle) ?? (() => {});
    // Every suspend, resume and close starts a new phase: what a resume
    // awaited (the Web Lock) acts only if nothing happened since (#82,
    // finding 6), or the page resumes while frozen again, or a closed peer
    // keeps the lock.
    let phase = 0;
    const item: Live = {
      close: () => {
        phase += 1;
        handle.close();
      },
      suspend: () => {
        phase += 1;
        handle.suspend();
        extra.afterSuspend?.();
      },
      resume: () => {
        const at = (phase += 1);
        const before = extra.beforeResume;
        if (before === undefined) {
          handle.resume();
          return;
        }
        before().then(
          (ok) => {
            // Stale: a suspend or close since released the claim, which
            // gives the lock back once granted (or a newer resume holds it).
            if (phase !== at) return;
            if (ok) handle.resume();
            else handle.close();
          },
          () => {
            if (phase === at) handle.close();
          }
        );
      }
    };
    live.add(item);
    handle.peer.onStateChange((state) => {
      if (state !== 'closed') return;
      stopWatch();
      live.delete(item);
      extra.onClosed?.();
    });
    if (signal === undefined) return handle.ready;
    let aborted = false;
    const onAbort = (): void => {
      aborted = true;
      handle.close();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    return handle.ready.then(
      (peer) => {
        signal.removeEventListener('abort', onAbort);
        return peer;
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        throw aborted ? new IwpcAbortError('connect', signal.reason) : error;
      }
    );
  }

  /**
   * A parent-side peer for `target`. One per window: two would both answer
   * its `$/connect`, and each acceptance ends the other's session (R8).
   */
  function startFor<R extends ContractDefinition>(
    target: Window,
    origin: string,
    connection: ConnectionOptions<R>,
    pin = false
  ): Promise<Peer<R>> {
    if (attached.has(target)) {
      return Promise.reject(
        new IwpcHandshakeError(
          'This window already has a peer of this iwpc instance; close it first'
        )
      );
    }
    // Refuses an origin that is not exact, before anything is recorded;
    // through the promise, as every other refusal (#82, finding 17).
    let handshake: Handshake;
    try {
      handshake = parentWindowHandshake(host, target, origin);
    } catch (error) {
      return Promise.reject(error);
    }
    attached.add(target);
    return start('parent', handshake, connection, {
      watch: (handle) => watchClosed(target, () => handle.gone('windowClosed')),
      onClosed: () => attached.delete(target),
      pin
    });
  }

  return {
    open(url, openOptions) {
      // Everything that can refuse is checked before a window opens, and
      // reported through the promise (#47).
      if (disposed) {
        return Promise.reject(
          new IwpcDisposedError('This iwpc instance was disposed')
        );
      }
      const signal = openOptions.signal;
      if (signal?.aborted === true) {
        return Promise.reject(new IwpcAbortError('connect', signal.reason));
      }
      let href: URL;
      try {
        checkConnection(openOptions, 'open');
        href = new URL(url, host.location.href);
        if (openOptions.noopener !== true) {
          checkOrigin(openOptions.origin ?? href.origin);
        } else {
          // A `BroadcastChannel` reaches only this origin.
          const own = host.location.origin;
          if (href.origin !== own) {
            throw new TypeError(
              `open(): a noopener child must be on this origin (${own}); '${href.href}' is not`
            );
          }
          if (
            openOptions.origin !== undefined &&
            checkOrigin(openOptions.origin) !== own
          ) {
            throw new TypeError(
              `open(): a noopener child is on this origin (${own}); 'origin' cannot be '${openOptions.origin}'`
            );
          }
        }
      } catch (error) {
        return Promise.reject(error);
      }
      const features = [
        openOptions.width === undefined ? '' : `width=${openOptions.width}`,
        openOptions.height === undefined ? '' : `height=${openOptions.height}`,
        openOptions.features ?? ''
      ];
      const target = openOptions.target ?? '_blank';
      if (openOptions.noopener === true) {
        const connectionId = createEpoch();
        const channel = openOptions.channel ?? DEFAULT_CHANNEL;
        href.searchParams.set(CONNECTION_PARAM, connectionId);
        // Listen first: a `noopener` child is never reachable afterwards.
        const peer = start(
          'parent',
          parentBroadcastHandshake(channel, connectionId),
          openOptions,
          {
            // No window to poll: the child page's Web Lock says whether it
            // is still there to come back (#82, finding 8).
            watch: (handle) =>
              watchConnectionLock(host, channel, connectionId, {
                active: () => handle.peer.state === 'reconnecting',
                grace:
                  openOptions.handshakeTimeout ??
                  options.handshakeTimeout ??
                  DEFAULT_HANDSHAKE_TIMEOUT,
                onGone: () => handle.gone('windowClosed')
              })
          }
        );
        host.open(href, target, featureString([...features, 'noopener']));
        return peer;
      }
      const child = host.open(href, target, featureString(features));
      if (child === null) {
        return Promise.reject(
          new IwpcHandshakeError(
            'The window could not be opened (popup blocked?)'
          )
        );
      }
      return startFor(child, openOptions.origin ?? href.origin, openOptions);
    },

    attach(target, attachOptions) {
      try {
        checkConnection(attachOptions, 'attach');
      } catch (error) {
        return Promise.reject(error);
      }
      if (attachOptions.sandboxed === true) {
        if (attachOptions.origin !== undefined) {
          return Promise.reject(
            new TypeError(
              "attach(): 'sandboxed' frames have an opaque origin; do not pass 'origin'"
            )
          );
        }
        return startFor(target, OPAQUE_ORIGIN, attachOptions, true);
      }
      return startFor(
        target,
        attachOptions.origin ?? host.location.origin,
        attachOptions
      );
    },

    connect(transport, connectOptions) {
      try {
        checkConnection(connectOptions, 'connect');
      } catch (error) {
        return Promise.reject(error);
      }
      // A closed transport carries nothing: refuse it now rather than wait
      // for the handshake timeout (#82, finding 12).
      if (transport.closed) {
        return Promise.reject(
          new IwpcHandshakeError('connect(): the transport is already closed')
        );
      }
      return start(
        connectOptions.role,
        transportHandshake(transport, connectOptions.role),
        connectOptions,
        {
          // One transport, one session: no second `$/connect` attempt, and
          // its end closes the peer.
          maxAttempts: 1,
          singleSession: true,
          watch: (handle) =>
            transport.onClose(() => handle.gone('transportClosed'))
        }
      );
    },

    parent<R extends ContractDefinition>(parentOptions: ParentOptions<R>) {
      // One live connection to the parent per page: two would each heal
      // the other away (R7) forever. Once it is over (its handshake failed,
      // or its peer closed, e.g. because the parent page went away, R15), a
      // new call starts a new peer with a new epoch: the model's child
      // reload, without reloading the page.
      // After dispose() it rejects, whether or not a connection was made
      // (#49): not the connected peer of before, not a handshake error.
      if (disposed) {
        return Promise.reject(
          new IwpcDisposedError('This iwpc instance was disposed')
        );
      }
      try {
        checkConnection(parentOptions, 'parent');
        checkMaxAttempts(parentOptions.maxAttempts);
      } catch (error) {
        return Promise.reject(error);
      }
      if (parentEntry !== undefined && !parentEntry.over.value) {
        // The page's one connection serves every caller (#82, finding 5):
        // each gets a `Peer` typed by its own contract, provided it asks
        // for the same connection.
        const differs = differingOption(parentEntry.options, parentOptions);
        if (differs !== undefined) {
          return Promise.reject(
            new TypeError(
              `parent(): this page already has a connection to its parent with another '${differs}'; close it first, or pass the same options`
            )
          );
        }
        return joinParent(parentEntry, parentOptions);
      }
      const over = { value: false };
      const markOver = (): void => {
        over.value = true;
      };
      let handshake: Handshake | null;
      try {
        handshake = parentHandshake(host, parentOptions);
      } catch (error) {
        return Promise.reject(error);
      }
      const connectionId = noopenerConnectionId(host);
      // The connection's own options: each caller's `signal` ends only its
      // own wait (`joinParent`).
      const connection: ParentOptions<R> = {
        ...parentOptions,
        signal: undefined
      };
      let handle: PeerHandle<R> | undefined;
      const onHandle = (made: PeerHandle<R>): void => {
        handle = made;
      };
      let cancel = (): void => handle?.close();
      let promise: Promise<Peer<R>>;
      if (handshake === null) {
        promise = Promise.reject(
          new IwpcHandshakeError(
            'This window has no opener, no parent frame and no iwpc channel in its URL'
          )
        );
      } else if (connectionId === null) {
        const opener = host.opener as Window | null;
        promise = start('child', handshake, connection, {
          onHandle,
          maxAttempts: parentOptions.maxAttempts,
          // A popup sees its opener close; a parent that crashed says no
          // goodbye, and the child would look for it for ever (#82,
          // finding 9).
          ...(opener === null
            ? {}
            : {
                watch: (handle: PeerHandle<R>) =>
                  watchClosed(opener, () => handle.gone('windowClosed'))
              }),
          onClosed: markOver
        });
      } else {
        // One live page per `noopener` connection (#39). The page may
        // freeze or be disposed while the lock is being taken: it waits in
        // `live` meanwhile, so that neither starts a peer in a frozen page
        // nor leaves the lock held (#82, finding 6).
        const opened = handshake;
        const claim = connectionClaim(
          host,
          parentOptions.channel ?? DEFAULT_CHANNEL,
          connectionId
        );
        promise = new Promise<Peer<R>>((resolve, reject) => {
          let phase: 'taking' | 'suspended' | 'closed' = 'taking';
          let tries = 0;
          const waiting: Live = {
            close: () => {
              if (phase === 'closed') return;
              phase = 'closed';
              live.delete(waiting);
              claim.release();
              opened.close();
              reject(new IwpcDisposedError('This iwpc instance was disposed'));
            },
            suspend: () => {
              if (phase !== 'taking') return;
              phase = 'suspended';
              claim.release();
            },
            resume: () => {
              if (phase !== 'suspended') return;
              phase = 'taking';
              attempt();
            }
          };
          const attempt = (): void => {
            const at = (tries += 1);
            claim.take().then(
              (ok) => {
                if (at !== tries || phase !== 'taking') return;
                live.delete(waiting);
                if (!ok) {
                  opened.close();
                  reject(
                    new IwpcHandshakeError(
                      'Another tab already holds this noopener connection (a duplicated tab, or its URL opened twice); close it or open a new child from the parent'
                    )
                  );
                  return;
                }
                resolve(
                  start('child', opened, connection, {
                    onHandle,
                    maxAttempts: parentOptions.maxAttempts,
                    onClosed: () => {
                      claim.release();
                      markOver();
                    },
                    afterSuspend: () => claim.release(),
                    beforeResume: () => claim.take()
                  })
                );
              },
              (error: unknown) => {
                if (at !== tries || phase !== 'taking') return;
                live.delete(waiting);
                opened.close();
                reject(error);
              }
            );
          };
          cancel = () => {
            if (handle === undefined) waiting.close();
            else handle.close();
          };
          live.add(waiting);
          attempt();
        });
      }
      // A rejected handshake is over too (start() also reports it through
      // onClosed; this covers the missing opener).
      promise.catch(markOver);
      const entry: ParentEntry = {
        connected: promise.then(() => {
          if (handle === undefined) throw new Error('no peer handle');
          return handle as unknown as PeerHandle<ContractDefinition>;
        }),
        over,
        options: parentOptions as unknown as ParentOptions<ContractDefinition>,
        waiting: 0,
        plain: false,
        cancel: () => cancel(),
        facades: new WeakMap()
      };
      entry.connected.catch(() => {});
      parentEntry = entry;
      return joinParent(entry, parentOptions);
    },

    bus(name, contract) {
      if (disposed)
        throw new IwpcDisposedError('This iwpc instance was disposed');
      recheck("bus(): 'contract' is not a valid contract", () =>
        defineContract(contract as never)
      );
      // One channel per name: every `bus()` of this name is a facade on
      // it with its own contract and listeners (#82, finding 20).
      let shared = buses.get(name);
      if (shared === undefined) {
        const channel = createBusChannel(name, options.onProtocolError, () => {
          // The last bus of this name closed.
          buses.delete(name);
          live.delete(item);
        });
        const item: Live = {
          close: () => channel.close(),
          suspend: () => channel.suspend(),
          resume: () => channel.resume()
        };
        live.add(item);
        shared = { channel, item };
        buses.set(name, shared);
      }
      return shared.channel.open(contract);
    },

    dispose
  };
}

/**
 * The `noopener` connection id in this page's URL, if any. Only a window
 * with neither an opener nor a parent frame is a `noopener` child: anyone
 * can put the parameter in a URL, and in a popup with an opener or in a
 * frame it would otherwise replace the window handshake (and its origin
 * check) with a same-origin `BroadcastChannel` (#82, finding 1).
 */
function noopenerConnectionId(host: Window): string | null {
  if (host.opener !== null && host.opener !== undefined) return null;
  const frameParent = host.parent as Window | null | undefined;
  if (
    frameParent !== undefined &&
    frameParent !== null &&
    frameParent !== host
  ) {
    return null;
  }
  const id = new URL(host.location.href).searchParams.get(CONNECTION_PARAM);
  return id === null || id === '' ? null : id;
}

/** The page's connection to its parent, shared by every `parent()` call. */
interface ParentEntry {
  /** Resolves when the connection is first `connected`. */
  readonly connected: Promise<PeerHandle<ContractDefinition>>;
  /** Its handshake failed, or its peer closed: `parent()` starts anew. */
  readonly over: { value: boolean };
  /** The first call's: what a later call must match. */
  readonly options: ParentOptions<ContractDefinition>;
  /** Callers with a `signal` still waiting for `connected`. */
  waiting: number;
  /** A caller without a `signal` asked: nothing but `close()` ends it. */
  plain: boolean;
  /** Ends the connection: every caller gave up before it connected. */
  readonly cancel: () => void;
  /** One promise per contract and call timeout, for calls without a `signal`. */
  readonly facades: WeakMap<object, Map<number | undefined, Promise<unknown>>>;
}

/**
 * The options that make a connection; a later `parent()` call must ask for
 * the same one. `remote` and `timeout` are the caller's own.
 */
function differingOption(
  first: ParentOptions<ContractDefinition>,
  next: ParentOptions<ContractDefinition>
): string | undefined {
  if (first.origin !== next.origin) return 'origin';
  if ((first.channel ?? DEFAULT_CHANNEL) !== (next.channel ?? DEFAULT_CHANNEL))
    return 'channel';
  if (first.handshakeTimeout !== next.handshakeTimeout)
    return 'handshakeTimeout';
  if (first.maxAttempts !== next.maxAttempts) return 'maxAttempts';
  if (
    first.heartbeat?.interval !== next.heartbeat?.interval ||
    first.heartbeat?.timeout !== next.heartbeat?.timeout
  )
    return 'heartbeat';
  return undefined;
}

/**
 * One caller's view of the shared connection: a `Peer` for its own
 * contract, and a wait that its own `signal` ends. When every caller has
 * given up before the connection was made, the connection ends too.
 */
function joinParent<R extends ContractDefinition>(
  entry: ParentEntry,
  options: ParentOptions<R>
): Promise<Peer<R>> {
  const signal = options.signal;
  if (signal?.aborted === true) {
    return Promise.reject(new IwpcAbortError('connect', signal.reason));
  }
  if (signal === undefined) {
    entry.plain = true;
    // The same contract and timeout get the same promise (and `Peer`).
    let byTimeout = entry.facades.get(options.remote);
    if (byTimeout === undefined) {
      byTimeout = new Map();
      entry.facades.set(options.remote, byTimeout);
    }
    const known = byTimeout.get(options.timeout);
    if (known !== undefined) return known as Promise<Peer<R>>;
    const made = entry.connected.then((handle) =>
      handle.facade(options.remote, options.timeout)
    );
    byTimeout.set(options.timeout, made);
    return made;
  }
  entry.waiting += 1;
  return new Promise<Peer<R>>((resolve, reject) => {
    let done = false;
    const finish = (): boolean => {
      if (done) return false;
      done = true;
      entry.waiting -= 1;
      signal.removeEventListener('abort', onAbort);
      return true;
    };
    const onAbort = (): void => {
      if (!finish()) return;
      reject(new IwpcAbortError('connect', signal.reason));
      // Nobody waits any more, and no caller without a signal asked.
      if (entry.waiting === 0 && !entry.plain) entry.cancel();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    entry.connected.then(
      (handle) => {
        if (finish()) resolve(handle.facade(options.remote, options.timeout));
      },
      (error: unknown) => {
        if (finish()) reject(error);
      }
    );
  });
}

function checkMaxAttempts(maxAttempts: number | undefined): void {
  if (maxAttempts === undefined || maxAttempts === Number.POSITIVE_INFINITY)
    return;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError(
      `parent(): 'maxAttempts' must be a whole number of at least 1, got ${String(maxAttempts)}`
    );
  }
}

function parentHandshake(
  host: Window,
  options: ParentOptions<ContractDefinition>
): Handshake | null {
  const connectionId = noopenerConnectionId(host);
  if (connectionId !== null) {
    // A `BroadcastChannel` reaches only this origin: a parent pinned to
    // another origin cannot be on it.
    if (
      options.origin !== undefined &&
      checkOrigin(options.origin) !== host.location.origin
    ) {
      throw new TypeError(
        `parent(): this is a noopener window, which reaches only its own origin (${host.location.origin}) and cannot connect to '${options.origin}'`
      );
    }
    return childBroadcastHandshake(
      options.channel ?? DEFAULT_CHANNEL,
      connectionId
    );
  }
  const target =
    host.opener !== null
      ? (host.opener as Window)
      : host.parent !== host
        ? host.parent
        : null;
  if (target === null) return null;
  if (options.origin === undefined && host.origin === OPAQUE_ORIGIN) {
    throw new TypeError(
      "parent(): this page has an opaque origin (a sandboxed iframe), so the parent's origin cannot be guessed; pass it: parent({ origin: 'https://parent.example', … })"
    );
  }
  return childWindowHandshake(
    host,
    target,
    options.origin ?? host.location.origin
  );
}

function featureString(parts: readonly string[]): string {
  return parts.filter((part) => part !== '').join(',');
}
