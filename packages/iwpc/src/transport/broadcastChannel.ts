import { TransportCore, toTransportError } from './core';
import { IwpcTransportError, type Transport } from './transport';

/** The channel name must be unique per connection: there is no addressing envelope. */
export function broadcastChannelTransport(name: string): Transport {
  const channel = new BroadcastChannel(name);
  const core = new TransportCore();

  const onMessage = (event: MessageEvent): void => core.emitMessage(event.data);
  const onMessageError = (): void => {};
  channel.addEventListener('message', onMessage);
  channel.addEventListener('messageerror', onMessageError);

  const close = (): void => {
    if (!core.finish()) return;
    channel.removeEventListener('message', onMessage);
    channel.removeEventListener('messageerror', onMessageError);
    channel.close();
  };

  return {
    send(message, transfer) {
      core.assertOpen();
      if (transfer !== undefined && transfer.length > 0) {
        throw new IwpcTransportError(
          'BroadcastChannel does not support transferables'
        );
      }
      try {
        channel.postMessage(message);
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
