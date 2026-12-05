import { messagePortTransport } from '../transport';
import type { Transport } from '../transport';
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
  let listener: ((event: MessageEvent) => void) | undefined;

  return {
    start(deliver) {
      listener = (event) => {
        if (event.source !== child || event.origin !== allowed) return;
        const data: unknown = event.data;
        if (looksLikeJsonRpc(data)) deliver(data);
      };
      host.addEventListener('message', listener);
    },
    createSession(_connectId: JsonRpcId) {
      const channel = new MessageChannel();
      const transport = messagePortTransport(channel.port1);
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
            : { open: () => messagePortTransport(port) };
        deliver(data, offer);
      };
      host.addEventListener('message', listener);
    },
    post(message: JsonRpcMessage) {
      parent.postMessage(message, { targetOrigin: allowed });
    },
    close() {
      if (listener !== undefined) host.removeEventListener('message', listener);
      listener = undefined;
    }
  };
}
