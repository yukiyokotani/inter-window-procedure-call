import { messagePortTransport } from '../transport';
import type { Transport } from '../transport';
import { TransportCore } from '../transport/core';
import { createEpoch } from '../wire';
import type { JsonRpcId, JsonRpcMessage } from '../wire';
import { looksLikeJsonRpc } from './filter';
import type { Handshake, SessionOffer } from './types';

/**
 * The parts of `Window` the window handshake uses (fake windows in tests
 * implement just these).
 */
export interface HandshakeWindow {
  addEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void
  ): void;
  removeEventListener(
    type: 'message',
    listener: (event: MessageEvent) => void
  ): void;
}

/** A window the handshake posts to (`childWindow`, `window.opener`, `window.parent`). */
export interface TargetWindow {
  postMessage(message: unknown, options: WindowPostMessageOptions): void;
}

/**
 * An origin the handshake talks to: an exact origin such as
 * `https://example.com`. `'*'` is refused: the parent transfers a session
 * port with its result, and the child posts `$/connect` with an explicit
 * `targetOrigin` (the design's rule).
 */
export function checkOrigin(origin: string): string {
  let normalized = 'null';
  try {
    normalized = new URL(origin).origin;
  } catch {
    // Not a URL ('*', 'null', ''): refused below.
  }
  if (normalized === 'null') {
    throw new TypeError(
      `iwpc needs an exact origin such as 'https://example.com' (got '${origin}'); ` +
        "'*' would hand the session to any page; for a sandboxed iframe (opaque origin) use attach(frame, { sandboxed: true })"
    );
  }
  return normalized;
}

/**
 * The allowed origin of a sandboxed frame (no `allow-same-origin`): its
 * documents have an opaque origin, which `event.origin` reports as `'null'`
 * and which no `targetOrigin` can name.
 */
export const OPAQUE_ORIGIN = 'null';

// ---------------------------------------------------------------------------
// Proof of the session (#82, finding 7)
//
// A `$/connect` result goes to `event.source` (with `targetOrigin` `'*'`
// for a sandboxed frame), which is whatever page the child window shows
// when it arrives: a page the window navigated to after posting its
// `$/connect` would get the session port, and could learn the first page's
// epoch from the result's id. So each child page makes a secret, sends it
// only to the parent's origin together with each `$/connect` (wrapped:
// `{ [CONNECT_KEY]: message, secret }`), and proves it as the first message
// on the session port. The parent's session transport delivers nothing and
// sends nothing until that proof arrived, and closes if anything else comes
// first or nothing within `PROOF_TIMEOUT`. A pinned parent (R14) pins the
// first page's secret, not only its epoch.

export const CONNECT_KEY = 'iwpc:connect';
export const PROOF_KEY = 'iwpc:proof';
/** How long a session waits for the child's proof before it closes. */
export const PROOF_TIMEOUT = 10_000;

/** A child's `$/connect` as posted on the window handshake path. */
export function wrapConnect(message: unknown, secret: string): unknown {
  return { [CONNECT_KEY]: message, secret };
}

function unwrapConnect(
  data: unknown
): { readonly message: unknown; readonly secret: string } | undefined {
  try {
    if (typeof data !== 'object' || data === null) return undefined;
    const record = data as Record<string, unknown>;
    const message = record[CONNECT_KEY];
    const secret = record['secret'];
    if (typeof secret !== 'string' || secret === '') return undefined;
    if (!looksLikeJsonRpc(message)) return undefined;
    return { message, secret };
  } catch {
    return undefined;
  }
}

function connectIdOf(message: unknown): unknown {
  try {
    return (message as { id?: unknown }).id;
  } catch {
    return undefined;
  }
}

/**
 * A session transport that holds everything until the child proved
 * `secret` on it: sends wait in a queue, and the first message received
 * must be the proof.
 */
function provenTransport(inner: Transport, secret: string): Transport {
  const core = new TransportCore();
  let proven = false;
  const queue: [unknown, Transferable[] | undefined][] = [];
  const close = (): void => {
    if (!core.finish()) return;
    clearTimeout(timer);
    queue.length = 0;
    inner.close();
  };
  const timer = setTimeout(close, PROOF_TIMEOUT);
  inner.onClose(close);
  inner.onMessage((data) => {
    if (proven) {
      core.emitMessage(data);
      return;
    }
    let ok = false;
    try {
      ok =
        typeof data === 'object' &&
        data !== null &&
        (data as Record<string, unknown>)[PROOF_KEY] === secret;
    } catch {
      ok = false;
    }
    if (!ok) {
      close();
      return;
    }
    proven = true;
    clearTimeout(timer);
    for (const [message, transfer] of queue.splice(0)) {
      try {
        inner.send(message, transfer);
      } catch {
        close();
        return;
      }
    }
  });
  return {
    send(message, transfer) {
      core.assertOpen();
      if (proven) inner.send(message, transfer);
      else queue.push([message, transfer]);
    },
    onMessage: (listener) => core.onMessage(listener),
    onClose: (listener) => core.onClose(listener),
    close,
    get closed() {
      return core.closed;
    }
  };
}

/**
 * Parent side of the window handshake. Accepts a message only when
 * `event.source` is the window it opened or attached and `event.origin` is
 * the allowed origin; every accepted `$/connect` gets a new `MessageChannel`
 * whose second port travels with the result (R1, R8).
 *
 * `origin` `OPAQUE_ORIGIN` (`attach(frame, { sandboxed: true })`): accepts
 * only messages whose `event.source` is the frame and whose `event.origin`
 * is `'null'`, and posts with `targetOrigin` `'*'`, the only way to reach an
 * opaque origin. The peer is pinned to the first child page it accepts
 * (R14). See the package README's security notes for what this trusts.
 */
export function parentWindowHandshake(
  host: HandshakeWindow,
  child: TargetWindow,
  origin: string
): Handshake {
  const opaque = origin === OPAQUE_ORIGIN;
  const allowed = opaque ? OPAQUE_ORIGIN : checkOrigin(origin);
  const targetOrigin = opaque ? '*' : allowed;
  // The port to transfer with each session's `$/connect` result.
  const remotePorts = new WeakMap<Transport, MessagePort>();
  // The secret that came with each `$/connect` id (the latest few).
  const secrets = new Map<unknown, string>();
  // R14: the secret of the first page a pinned parent accepted.
  let pinned: string | undefined;
  let listener: ((event: MessageEvent) => void) | undefined;

  return {
    start(deliver) {
      listener = (event) => {
        if (event.source !== child || event.origin !== allowed) return;
        const wrapped = unwrapConnect(event.data);
        if (wrapped === undefined) return;
        if (opaque && pinned !== undefined && wrapped.secret !== pinned) return;
        const id = connectIdOf(wrapped.message);
        if (!secrets.has(id)) {
          secrets.set(id, wrapped.secret);
          if (secrets.size > 64) {
            const oldest = secrets.keys().next();
            if (oldest.done !== true) secrets.delete(oldest.value);
          }
        }
        deliver(wrapped.message);
      };
      host.addEventListener('message', listener);
    },
    createSession(connectId: JsonRpcId) {
      const secret = secrets.get(connectId) ?? createEpoch();
      if (opaque) pinned ??= secret;
      const channel = new MessageChannel();
      const transport = provenTransport(
        messagePortTransport(channel.port1),
        secret
      );
      remotePorts.set(transport, channel.port2);
      return transport;
    },
    post(message: JsonRpcMessage, session?: Transport) {
      const port = session === undefined ? undefined : remotePorts.get(session);
      if (session !== undefined) remotePorts.delete(session);
      child.postMessage(message, {
        targetOrigin,
        transfer: port === undefined ? [] : [port]
      });
    },
    close() {
      if (listener !== undefined) host.removeEventListener('message', listener);
      listener = undefined;
    }
  };
}

/**
 * Child side of the window handshake: posts `$/connect` to `window.opener`
 * or `window.parent` with an explicit `targetOrigin`, and takes a result
 * only from that window and origin. The port that comes with a result is
 * wrapped in a transport only if the peer opens it (shell obligation 5).
 */
export function childWindowHandshake(
  host: HandshakeWindow,
  parent: TargetWindow,
  origin: string
): Handshake {
  const allowed = checkOrigin(origin);
  // This page's secret: posted only to the parent's origin, proven on the
  // session port (finding 7).
  const secret = createEpoch();
  let listener: ((event: MessageEvent) => void) | undefined;

  return {
    start(deliver) {
      listener = (event) => {
        if (event.source !== parent || event.origin !== allowed) return;
        const data: unknown = event.data;
        if (!looksLikeJsonRpc(data)) return;
        const port = event.ports[0];
        const offer: SessionOffer | undefined =
          port === undefined
            ? undefined
            : {
                open: () => {
                  const transport = messagePortTransport(port);
                  transport.send({ [PROOF_KEY]: secret });
                  return transport;
                }
              };
        deliver(data, offer);
      };
      host.addEventListener('message', listener);
    },
    post(message: JsonRpcMessage) {
      parent.postMessage(wrapConnect(message, secret), {
        targetOrigin: allowed
      });
    },
    close() {
      if (listener !== undefined) host.removeEventListener('message', listener);
      listener = undefined;
    }
  };
}
