// SharedWorker for browser/platform.spec.ts: counts the pages connected to it.
let ports = 0;
onconnect = (e) => {
  const port = e.ports[0];
  ports += 1;
  port.onmessage = () => port.postMessage({ ports });
  port.start();
};
