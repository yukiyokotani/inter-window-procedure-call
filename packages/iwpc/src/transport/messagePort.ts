import { TransportCore, toTransportError } from './core';
import type { Transport } from './transport';

export function messagePortTransport(port: MessagePort): Transport {
  const core = new TransportCore();

  const close = (): void => {
    if (!core.finish()) return;
    port.removeEventListener('message', onMessage);
    port.removeEventListener('messageerror', onMessageError);
    port.removeEventListener('close', close);
    port.close();
  };
  const onMessage = (event: MessageEvent): void => core.emitMessage(event.data);
  const onMessageError = (): void => {};

  port.addEventListener('message', onMessage);
  port.addEventListener('messageerror', onMessageError);
  // Not every browser dispatches `close` on a MessagePort; where it is
  // unsupported the listener is simply never called.
  port.addEventListener('close', close);
  port.start();

  return {
    send(message, transfer) {
      core.assertOpen();
      try {
        port.postMessage(message, transfer ?? []);
      } catch (error) {
        throw toTransportError(error, 'post message');
      }
    },
    onMessage: (listener) => core.onMessage(listener),
    onClose: (listener) => core.onClose(listener),
    close,
    get closed() {
      return core.closed;
    }
  };
}
