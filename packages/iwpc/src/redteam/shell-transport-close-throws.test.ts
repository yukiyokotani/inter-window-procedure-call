import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import type { Peer } from '../peer';
import { createMemoryTransportPair } from '../transport';
import type { Transport } from '../transport';

/**
 * `PeerShell.#execute('closeTransport')` calls `transport.close()` with no
 * guard (peer.ts), while `send` throwing is handled. A user transport given to
 * `connect()` whose `close()` throws aborts the effect loop of the dispose
 * step: `step` already moved the core to closed, but the `stateChanged`
 * effect never runs, so `peer.state` stays `connected` forever and state
 * listeners never hear `closed`. `peer.close()` itself throws.
 */

const api = defineContract({ hang: { result: v.number() } });
const none = defineContract({});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a transport whose close() throws', () => {
  // REDTEAM: peer.close() should not throw and the peer should end `closed`
  // (listeners told), whatever the transport's close() does. Observed:
  // close() rethrows 'close boom'; afterwards `peer.state === 'connected'`
  // (also after a second close()), no listener hears `closed`.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/46
  it.fails('peer.close() still reaches closed and does not throw', async () => {
    const [inner, other] = createMemoryTransportPair();
    const throwing: Transport = {
      send: (m, t) => inner.send(m, t),
      onMessage: (l) => inner.onMessage(l),
      onClose: (l) => inner.onClose(l),
      close: () => {
        inner.close();
        throw new Error('close boom');
      },
      get closed() {
        return inner.closed;
      }
    };
    const parentIwpc = createIwpc(window);
    const childIwpc = createIwpc(window, {
      serve: implement(api, {
        hang: () => new Promise<number>(() => {})
      }) as unknown as Implementation<ContractDefinition>
    });
    const pp = parentIwpc.connect(throwing, { remote: api, role: 'parent' });
    void childIwpc.connect(other, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = (await pp) as Peer<typeof api>;
    const states: string[] = [];
    peer.onStateChange((s) => states.push(s));
    let thrown: unknown;
    try {
      peer.close();
    } catch (error) {
      thrown = error;
    }
    try {
      peer.close();
    } catch {
      // second attempt
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(peer.state).toBe('closed');
    expect(states).toEqual(['closed']);
    expect(thrown).toBeUndefined();
  });
});
