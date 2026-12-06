import * as v from 'valibot';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineContract } from './contract';
import { IwpcAbortError, IwpcInvalidResultError } from './errors';
import { createIwpc } from './iwpc';
import type { Iwpc } from './iwpc';
import { openNoopenerParent, parentApi } from './test-helpers/binding';

/**
 * #82, finding 5: one connection to the parent per page, shared by every
 * `parent()` call; each caller gets a `Peer` for its own contract, and its
 * own `signal` ends only its own wait.
 */

const instances: Iwpc[] = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
  vi.restoreAllMocks();
});

function child(): { iwpc: Iwpc; parentIwpc: Iwpc } {
  const { parentIwpc, host } = openNoopenerParent();
  const iwpc = createIwpc(host);
  instances.push(iwpc, parentIwpc);
  return { iwpc, parentIwpc };
}

// The same procedure, read with a schema that refuses what the parent sends.
const strict = defineContract({ hello: { result: v.literal('hello') } });

describe('parent() shared by several callers (#82, finding 5)', () => {
  it('each caller gets a Peer typed and validated by its own contract', async () => {
    const { iwpc } = child();
    const [loose, picky] = await Promise.all([
      iwpc.parent({ remote: parentApi }),
      iwpc.parent({ remote: strict })
    ]);
    await expect(loose.call.hello()).resolves.toBe('hi');
    await expect(picky.call.hello()).rejects.toBeInstanceOf(
      IwpcInvalidResultError
    );
    // One connection: closing either closes both.
    picky.close();
    expect(loose.state).toBe('closed');
  });

  it('another origin or channel for the live connection is refused', async () => {
    const { iwpc } = child();
    const first = iwpc.parent({ remote: parentApi });
    await expect(
      iwpc.parent({ remote: parentApi, channel: 'other' })
    ).rejects.toBeInstanceOf(TypeError);
    await expect(
      iwpc.parent({ remote: parentApi, handshakeTimeout: 1_234 })
    ).rejects.toBeInstanceOf(TypeError);
    await first;
  });

  it("a caller's signal ends its own wait; the connection goes on for the others", async () => {
    const { iwpc } = child();
    const a = new AbortController();
    const first = iwpc.parent({ remote: parentApi, signal: a.signal });
    const second = iwpc.parent({ remote: strict });
    a.abort();
    await expect(first).rejects.toBeInstanceOf(IwpcAbortError);
    const peer = await second;
    expect(peer.state).toBe('connected');
  });

  it('when every caller gave up before it connected, the connection ends', async () => {
    const { iwpc } = child();
    const a = new AbortController();
    const first = iwpc.parent({ remote: parentApi, signal: a.signal });
    a.abort();
    await expect(first).rejects.toBeInstanceOf(IwpcAbortError);
    // A new call starts a new connection.
    const again = await iwpc.parent({ remote: parentApi });
    expect(again.state).toBe('connected');
  });
});
