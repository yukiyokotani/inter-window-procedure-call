/**
 * Plain page (no iwpc) for browser/platform.spec.ts: the browser facts the
 * window-tree design (#73) relies on. Each helper is driven from the test.
 */

type Log = [at: number, what: string][];

const log: Log = [];
const note = (what: string) => log.push([Date.now(), what]);

const savedOpener = window.opener as Window | null;
const opened: Record<string, Window | null> = {};
const channels: BroadcastChannel[] = [];

const facts = {
  log,
  ready: true,
  /** Opens a page; `noopener` returns no reference. */
  open(name: string, url: string, noopener: boolean) {
    opened[name] = window.open(url, name, noopener ? 'noopener' : '');
    return opened[name] !== null;
  },
  /** On pagehide (not persisted or persisted), close the windows opened. */
  closeChildrenOnPagehide() {
    addEventListener('pagehide', (e) => {
      for (const w of Object.values(opened)) w?.close();
      try {
        localStorage.setItem('pagehide-close', String(e.persisted));
      } catch {
        // ignore
      }
    });
  },
  childClosed(name: string) {
    return opened[name]?.closed ?? null;
  },
  /** On pagehide, post on a BroadcastChannel. */
  postOnPagehide(channel: string) {
    const bc = new BroadcastChannel(channel);
    channels.push(bc);
    addEventListener('pagehide', (e) =>
      bc.postMessage({ pagehide: e.persisted, at: Date.now() })
    );
  },
  listen(channel: string) {
    const bc = new BroadcastChannel(channel);
    channels.push(bc);
    bc.onmessage = (e) => note(`bc:${JSON.stringify(e.data)}`);
  },
  /** Holds a Web Lock for the life of the page. */
  holdLock(name: string) {
    return new Promise<boolean>((granted) => {
      void navigator.locks.request(name, () => {
        granted(true);
        return new Promise(() => {});
      });
    });
  },
  /** Queues for a Web Lock; notes the time it is granted. */
  waitLock(name: string) {
    void navigator.locks.request(name, () => {
      note(`lock:${name}`);
      return new Promise(() => {});
    });
  },
  /** `window.opener` now, and the reference saved when the page loaded. */
  openerClosed() {
    return {
      opener:
        window.opener === null ? 'null' : (window.opener as Window).closed,
      saved: savedOpener === null ? 'null' : savedOpener.closed
    };
  },
  selfClose() {
    window.close();
  },
  async sharedWorker() {
    if (typeof SharedWorker === 'undefined') return 'undefined';
    try {
      const w = new SharedWorker(new URL('./facts-worker.js', import.meta.url));
      const reply = await new Promise<unknown>((resolve, reject) => {
        w.port.onmessage = (e) => resolve(e.data);
        w.onerror = () => reject(new Error('worker error'));
        w.port.start();
        w.port.postMessage('count');
        setTimeout(() => reject(new Error('no reply')), 3_000);
      });
      return JSON.stringify(reply);
    } catch (e) {
      return `error: ${String(e)}`;
    }
  }
};

(window as unknown as { facts: typeof facts }).facts = facts;
