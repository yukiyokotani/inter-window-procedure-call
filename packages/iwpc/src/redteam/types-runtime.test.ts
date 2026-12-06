/**
 * REDTEAM runtime reproduction: `it.fails` marks a runtime bug (it starts
 * failing, i.e. passing, when fixed). The type-promise breaks that used to
 * live here (#41-#51) are regression tests in src/contract/holes.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  createIwpc,
  defineContract,
  implement,
  type ContractDefinition,
  type Implementation
} from '../index';
import { createMemoryTransportPair } from '../testing';

/** Connects a client (role `clientRole`) to a server serving `serve`. */
async function pair<R extends ContractDefinition>(
  remote: R,
  serve: unknown,
  clientRole: 'parent' | 'child' = 'parent'
) {
  const [a, b] = createMemoryTransportPair();
  const server = createIwpc(window, {
    serve: serve as Implementation<ContractDefinition>
  });
  const client = createIwpc(window);
  const [, peer] = await Promise.all([
    server.connect(a, {
      remote: defineContract({}),
      role: clientRole === 'parent' ? 'child' : 'parent'
    }),
    client.connect(b, { remote, role: clientRole, timeout: 300 })
  ]);
  return peer;
}

describe('REDTEAM types: runtime', () => {
  // REDTEAM (high): the child's `$/connect` id is `<epoch>:<attempt>` and its
  // call ids are `<epoch>:<seq>` (seq from 0), so the 2nd call (seq 1) has the
  // id of the 1st $/connect. Its response is taken as an invalid $/connect
  // result (onProtocolError 'invalidConnectResult') and the call times out.
  // Every call from a child-role peer should resolve.
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/38
  // Fixed (#38): `$/connect` ids are `<epoch>:c<attempt>` (R16).
  it('a child-role peer can make two calls in a row', async () => {
    const c = defineContract({ a: { result: z.number() } });
    const peer = await pair(c, implement(c, { a: () => 1 }), 'child');
    await expect(peer.call.a()).resolves.toBe(1);
    await expect(peer.call.a()).resolves.toBe(1);
  });
});
