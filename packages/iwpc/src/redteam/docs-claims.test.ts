/**
 * Red-team checks of claims made in packages/iwpc/README.md and docs/DESIGN.md.
 * `it.fails` = a reproduced discrepancy (the default run stays green); plain
 * `it` = a claim that held up.
 */
import * as v from 'valibot';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  IwpcAbortError,
  IwpcDisposedError,
  IwpcError,
  IwpcHandshakeError,
  IwpcProtocolError,
  IwpcRemoteError,
  IwpcTransportError,
  createIwpc,
  defineContract,
  implement
} from '../index';
import { createMemoryTransportPair } from '../testing';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  boom: { result: v.string() },
  echo: { params: v.object({ x: v.unknown() }), result: v.unknown() }
});
const noApi = defineContract({});

/** `rewrite` changes what the parent sends, as a peer that skips checks. */
async function pair(rewrite?: (message: unknown) => unknown) {
  const [parentEnd, childEnd] = createMemoryTransportPair();
  if (rewrite !== undefined) {
    const send = parentEnd.send.bind(parentEnd);
    parentEnd.send = (message, transfer) => send(rewrite(message), transfer);
  }
  const child = createIwpc(window, {
    serve: implement(api, {
      add: ({ a, b }) => a + b,
      boom: () => {
        const error = new TypeError('kaboom');
        error.stack = 'SECRET STACK';
        throw error;
      },
      echo: ({ x }) => x
    })
  });
  const parent = createIwpc(window);
  const [peer] = await Promise.all([
    parent.connect(parentEnd, { remote: api, role: 'parent' }),
    child.connect(childEnd, { remote: noApi, role: 'child' })
  ]);
  return {
    peer,
    dispose: () => {
      parent.dispose();
      child.dispose();
    }
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('README: errors', () => {
  // REDTEAM: README.md:238 says IwpcProtocolError is "Reported to
  // onProtocolError, not thrown". A call whose params are not an object or
  // array (reachable with a cast or from JS) is answered -32600 and the
  // caller's promise rejects with IwpcProtocolError ('remoteRejected').
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/49
  // Decided (#49): the behaviour stays, the README now lists it: a call the
  // other side answers -32600 rejects with IwpcProtocolError. Since #82
  // (finding 25) iwpc refuses such params before sending (a TypeError), so
  // the wire is rewritten here as by a peer that does not check them.
  it('a call answered "invalid request" rejects with IwpcProtocolError, as documented', async () => {
    const { peer, dispose } = await pair((message) =>
      (message as { method?: string }).method === 'add'
        ? { ...(message as object), params: 5 }
        : message
    );
    const error: unknown = await peer.call
      .add({ a: 2, b: 3 })
      .catch((e: unknown) => e);
    dispose();
    expect(error).toBeInstanceOf(IwpcProtocolError);
  });

  it('a thrown handler error arrives as IwpcRemoteError without the remote stack', async () => {
    const { peer, dispose } = await pair();
    const error = (await peer.call
      .boom()
      .catch((e: unknown) => e)) as IwpcRemoteError;
    dispose();
    expect(error).toBeInstanceOf(IwpcRemoteError);
    expect(error).toBeInstanceOf(IwpcError);
    expect(error.code).toBe(-32000);
    expect(error.remoteName).toBe('TypeError');
    expect(error.message).toBe('kaboom');
    expect(error.data).toEqual({ name: 'TypeError' });
    expect(String(error.stack)).not.toContain('SECRET STACK');
  });

  it('a function in params rejects with IwpcTransportError and the session stays up', async () => {
    const { peer, dispose } = await pair();
    await expect(peer.call.echo({ x: () => 1 })).rejects.toBeInstanceOf(
      IwpcTransportError
    );
    await expect(peer.call.add({ a: 1, b: 2 })).resolves.toBe(3);
    dispose();
  });
});

describe('README: open / attach / parent', () => {
  // REDTEAM: README.md:220 and DESIGN.md "Public API": open/attach/connect/
  // parent reject with IwpcDisposedError after dispose(). parent() on a
  // disposed instance with no opener rejects IwpcHandshakeError instead
  // (iwpc.ts:326-334 builds the handshake before start() checks `disposed`).
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/49
  // Fixed (#49): parent() checks `disposed` first.
  it('parent() after dispose() rejects with IwpcDisposedError', async () => {
    const iwpc = createIwpc(window);
    iwpc.dispose();
    await expect(iwpc.parent({ remote: noApi })).rejects.toBeInstanceOf(
      IwpcDisposedError
    );
  });

  // REDTEAM: open() with an invalid origin opens the popup first and then
  // throws TypeError synchronously (not a rejected promise), leaving an
  // orphan popup (iwpc.ts:267-281: host.open before checkOrigin).
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/47
  // Fixed (#47): options and the signal are checked before any window opens.
  it('open() with origin "*" refuses before opening a window', () => {
    const fakeChild = { closed: false, postMessage() {} };
    const open = vi
      .spyOn(window, 'open')
      .mockReturnValue(fakeChild as unknown as Window);
    let threw = false;
    try {
      void iwpcFor()
        .open('/child/', { remote: api, origin: '*' })
        .catch(() => {});
    } catch {
      threw = true;
    }
    expect(threw).toBe(false); // a TypeError rejection, not a sync throw
    expect(open).not.toHaveBeenCalled();
  });

  // REDTEAM: open() with an already-aborted signal rejects IwpcAbortError
  // but still opens the popup (window mode: host.open before start();
  // noopener: start() rejects, then `if (!disposed) host.open(...)`).
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/47
  // Fixed (#47).
  it.each([false, true])(
    'open() with an aborted signal does not open a window (noopener=%s)',
    async (noopener) => {
      const fakeChild = { closed: false, postMessage() {} };
      const open = vi
        .spyOn(window, 'open')
        .mockReturnValue(fakeChild as unknown as Window);
      const result = iwpcFor().open('/child/', {
        remote: api,
        noopener,
        signal: AbortSignal.abort()
      });
      await expect(result).rejects.toBeInstanceOf(IwpcAbortError);
      expect(open).not.toHaveBeenCalled();
    }
  );

  it('attach() notices a closed window within 250 ms', async () => {
    vi.useFakeTimers();
    const target = { closed: false, postMessage() {} };
    const promise = iwpcFor().attach(target as unknown as Window, {
      remote: api
    });
    const settled = vi.fn();
    promise.catch(settled);
    target.closed = true;
    await vi.advanceTimersByTimeAsync(250);
    expect(settled).toHaveBeenCalledWith(expect.any(IwpcHandshakeError));
  });

  it('parent() returns the same promise for the same contract; another contract gets its own Peer on the same connection (#82, finding 5)', () => {
    const iwpc = iwpcFor();
    const a = iwpc.parent({ remote: noApi });
    a.catch(() => {});
    expect(iwpc.parent({ remote: noApi })).toBe(a);
    const b = iwpc.parent({ remote: api });
    b.catch(() => {});
    expect(b).not.toBe(a);
  });

  // REDTEAM: pagehide disposes the instance for good (iwpc.ts:167-168), so a
  // page restored from the back/forward cache (pageshow persisted) keeps a
  // dead instance; nothing in the README mentions bfcache.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/26
  // Fixed (#26): a page that goes into the cache gets `pagehide` with
  // `persisted` and is suspended, not disposed (R13). A plain `pagehide`
  // (the page is unloading) still disposes.
  it('an instance is usable again after pagehide + pageshow (bfcache restore)', () => {
    const iwpc = createIwpc(window);
    const transition = (type: string) =>
      Object.assign(new Event(type), { persisted: true });
    window.dispatchEvent(transition('pagehide'));
    window.dispatchEvent(transition('pageshow'));
    expect(() => iwpc.bus('x', noApi).close()).not.toThrow();
  });
});

const instances: { dispose(): void }[] = [];
function iwpcFor() {
  const iwpc = createIwpc(window);
  instances.push(iwpc);
  return iwpc;
}
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
});

describe('DESIGN: "ids come from crypto.randomUUID"', () => {
  // REDTEAM: crypto.randomUUID exists only in secure contexts (https,
  // localhost). On a plain-http origin (intranet host, LAN IP dev server)
  // every connect/open/parent throws a TypeError from createEpoch()
  // (wire/jsonrpc.ts:263-264, peer.ts:237); README/DESIGN never say iwpc
  // needs a secure context. Simulated by removing randomUUID, keeping
  // getRandomValues (which insecure contexts do have).
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/42
  // Fixed (#42): createEpoch falls back to crypto.getRandomValues.
  it('connect() works where crypto.randomUUID is unavailable (non-secure context)', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', {
      getRandomValues: real.getRandomValues.bind(real)
    });
    try {
      const { peer, dispose } = await pair();
      await expect(peer.call.add({ a: 1, b: 2 })).resolves.toBe(3);
      dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
