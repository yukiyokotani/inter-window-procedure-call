import type { Transport } from '../transport';
import type { JsonRpcMessage } from '../wire';
import { ReservedMethod } from '../wire';
import type { Handshake } from './types';

/**
 * The handshake over one user-supplied transport (`iwpc.connect`): the
 * handshake path and the session share it. Its messages are split by kind:
 *
 * - parent: a request for `$/connect` goes to the handshake, everything else
 *   to the session;
 * - child: a response whose id is one of its own `$/connect` ids goes to the
 *   handshake, everything else to the session. `$/connect` ids
 *   (`<epoch>:c<attempt>`) are never request ids (`<epoch>:<n>`), so a
 *   response to a call or ping cannot be taken for one (R16, #38).
 *
 * One transport gives one session: the transport cannot be replaced, so when
 * it closes the peer closes too (`iwpc.connect` arranges that), and the child
 * gets a single `$/connect` attempt. FIFO on the one transport keeps the
 * result ahead of the parent's first session message.
 */
export function transportHandshake(
  transport: Transport,
  role: 'parent' | 'child'
): Handshake {
  const sessionListeners = new Set<(data: unknown) => void>();
  const connectIds = new Set<unknown>();
  /** Parent: the `$/connect` id it answered. */
  let accepted: unknown;
  let unsubscribe: (() => void) | undefined;

  const isHandshake = (data: unknown): boolean => {
    try {
      if (typeof data !== 'object' || data === null) return false;
      const message = data as { method?: unknown; id?: unknown };
      if (role === 'parent') {
        // Once a session runs on this transport, a `$/connect` with another
        // id cannot start a new one (there is no second transport): it goes
        // to the session, which answers it "method not found".
        return (
          message.method === ReservedMethod.Connect &&
          (accepted === undefined || message.id === accepted)
        );
      }
      return message.method === undefined && connectIds.has(message.id);
    } catch {
      return false;
    }
  };

  const session: Transport = {
    send: (message, transfer) => transport.send(message, transfer),
    onMessage(listener) {
      const entry = (data: unknown): void => listener(data);
      sessionListeners.add(entry);
      return () => {
        sessionListeners.delete(entry);
      };
    },
    onClose: (listener) => transport.onClose(listener),
    close: () => transport.close(),
    get closed() {
      return transport.closed;
    }
  };

  return {
    start(deliver) {
      unsubscribe = transport.onMessage((data) => {
        if (isHandshake(data)) {
          deliver(data, role === 'child' ? { open: () => session } : undefined);
          return;
        }
        for (const listener of [...sessionListeners]) listener(data);
      });
    },
    createSession: role === 'parent' ? () => session : undefined,
    post(message: JsonRpcMessage) {
      if (
        'method' in message &&
        message.method === ReservedMethod.Connect &&
        'id' in message
      ) {
        connectIds.add(message.id);
      }
      if (role === 'parent' && 'result' in message) accepted = message.id;
      transport.send(message);
    },
    close() {
      // Called when the peer has closed: the one session this transport
      // can carry is over (or never started), so the transport goes too.
      unsubscribe?.();
      unsubscribe = undefined;
      transport.close();
    }
  };
}
