import { createIwpc, messagePortTransport } from '@silurus/iwpc';

import { childApi } from './contract';

const iwpc = createIwpc(window);

// Default: window.open() + a dedicated MessageChannel for this connection.
export const popup = () => iwpc.open('/child/', { remote: childApi });

// noopener: no window reference; the session runs over a BroadcastChannel.
// Same origin only.
export const detached = () =>
  iwpc.open('/child/', { remote: childApi, noopener: true });

// An iframe, possibly cross-origin: name the other side's exact origin.
export function embed(frame: HTMLIFrameElement) {
  return iwpc.attach(frame.contentWindow as Window, {
    remote: childApi,
    origin: 'https://embed.example'
  });
}

// Any other pipe: give iwpc a Transport. Here, a dedicated worker.
export function worker(url: URL) {
  const { port1, port2 } = new MessageChannel();
  const w = new Worker(url, { type: 'module' });
  w.postMessage({ port: port2 }, [port2]);
  return iwpc.connect(messagePortTransport(port1), {
    remote: childApi,
    role: 'parent'
  });
}
