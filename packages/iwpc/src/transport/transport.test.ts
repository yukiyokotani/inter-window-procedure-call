import { broadcastChannelTransport } from './broadcastChannel';
import { runTransportContract } from './contract';
import { createMemoryTransportPair } from './memory';
import { messagePortTransport } from './messagePort';

runTransportContract('messagePort', {
  create: () => {
    const { port1, port2 } = new MessageChannel();
    return [messagePortTransport(port1), messagePortTransport(port2)];
  },
  peerCloseSignals: true,
  supportsTransfer: true
});

let channelCounter = 0;
runTransportContract('broadcastChannel', {
  create: () => {
    const name = `iwpc-test-${channelCounter++}`;
    return [broadcastChannelTransport(name), broadcastChannelTransport(name)];
  },
  peerCloseSignals: false,
  supportsTransfer: false
});

runTransportContract('memory', {
  create: () => createMemoryTransportPair(),
  peerCloseSignals: true,
  supportsTransfer: true
});
