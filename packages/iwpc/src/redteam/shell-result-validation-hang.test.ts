import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { createIwpc } from '../iwpc';
import type { Peer } from '../peer';
import { createMemoryTransportPair } from '../transport';

/**
 * The call timer is cleared when the response arrives; result validation
 * (`PeerShell.#resolveValidated`) then runs with no deadline and is not tied
 * to `close()`. An async result schema that never settles (or is very slow)
 * keeps the call pending forever, past its `timeout` and past `peer.close()`,
 * contrary to README "Every call ends: through its response, its timeout,
 * its signal, or the end of the session".
 */

const served = defineContract({
  get: { result: v.number() }
});
const neverSchema = {
  '~standard': {
    version: 1 as const,
    vendor: 'redteam',
    validate: () => new Promise<never>(() => {})
  }
};
const remote = defineContract({ get: { result: neverSchema } });
const none = defineContract({});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('result validation has no deadline', () => {
  // REDTEAM: the call should still settle (timeout or IwpcDisposedError on
  // close). Observed: it never settles, even after its 100 ms timeout and
  // after peer.close().
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/50
  // Fixed (#50): validation ends at the call's deadline and on close.
  it('a call whose result schema never settles still ends', async () => {
    const [a, b] = createMemoryTransportPair();
    const childIwpc = createIwpc(window, {
      serve: implement(served, {
        get: () => 1
      }) as unknown as Implementation<ContractDefinition>
    });
    const parentIwpc = createIwpc(window);
    const pp = parentIwpc.connect(a, { remote, role: 'parent' });
    void childIwpc.connect(b, { remote: none, role: 'child' });
    await vi.advanceTimersByTimeAsync(0);
    const peer = (await pp) as Peer<typeof remote>;
    let settled = false;
    void peer.call.get({ timeout: 100 }).then(
      () => (settled = true),
      () => (settled = true)
    );
    await vi.advanceTimersByTimeAsync(1_000);
    peer.close();
    await vi.advanceTimersByTimeAsync(1_000);
    try {
      expect(settled).toBe(true);
    } finally {
      parentIwpc.dispose();
      childIwpc.dispose();
    }
  });
});
