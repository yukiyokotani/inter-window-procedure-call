import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createIwpc, defineContract, implement } from '.';
import type { ContractDefinition, Iwpc } from '.';
import { createMemoryTransportPair } from './testing';
import type { Transport } from './transport';

/**
 * #40: a handler that returns nothing answers `result: null` (JSON-RPC needs
 * the member; JSON drops an `undefined` one), and a result schema that
 * refuses `null` but takes `undefined` reads it back as `undefined`.
 */

const instances: Iwpc[] = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
});

/** A memory pair that records what crosses it, optionally through JSON. */
function pair(json: boolean): {
  ends: readonly [Transport, Transport];
  sent: unknown[];
} {
  const [a, b] = createMemoryTransportPair();
  const sent: unknown[] = [];
  const wrap = (t: Transport): Transport => ({
    send: (message) => {
      sent.push(message);
      t.send(json ? JSON.parse(JSON.stringify(message)) : message);
    },
    onMessage: (listener) => t.onMessage(listener),
    onClose: (listener) => t.onClose(listener),
    close: () => t.close(),
    get closed() {
      return t.closed;
    }
  });
  return { ends: [wrap(a), wrap(b)], sent };
}

const none = defineContract({});

/** `serve` answers on one end; the caller's peer uses `remote`. */
async function connect<R extends ContractDefinition>(
  /** Any contract's `implement()`. */
  serve: object,
  remote: R,
  json: boolean
) {
  const { ends, sent } = pair(json);
  const callee = createIwpc(window, { serve: serve as never });
  const caller = createIwpc(window, { timeout: 500 });
  instances.push(callee, caller);
  const [peer] = await Promise.all([
    caller.connect(ends[0], { remote, role: 'parent' }),
    callee.connect(ends[1], { remote: none, role: 'child' })
  ]);
  return { peer, sent };
}

describe('a handler that returns nothing (#40)', () => {
  for (const json of [false, true]) {
    const over = json ? 'over JSON' : 'over structured clone';

    it(`answers result: null, and a void call resolves with undefined (${over})`, async () => {
      const c = defineContract({ save: { result: z.void() } });
      const { peer, sent } = await connect(
        implement(c, { save: () => {} }),
        c,
        json
      );
      await expect(peer.call.save()).resolves.toBeUndefined();
      // The last response: the first one is the `$/connect` result.
      const response = sent
        .filter((m) => typeof m === 'object' && m !== null && 'result' in m)
        .at(-1);
      expect(response).toMatchObject({ result: null });
    });

    it(`v.undefined() resolves with undefined (${over})`, async () => {
      const c = defineContract({ save: { result: v.undefined() } });
      const { peer } = await connect(
        implement(c, { save: () => undefined }),
        c,
        json
      );
      await expect(peer.call.save()).resolves.toBeUndefined();
    });
  }

  it('a null result stays null for a schema that takes null', async () => {
    const c = defineContract({ find: { result: z.null() } });
    const { peer } = await connect(implement(c, { find: () => null }), c, true);
    await expect(peer.call.find()).resolves.toBeNull();
  });

  it('a schema that takes both null and undefined gets null', async () => {
    const c = defineContract({ find: { result: z.null().or(z.undefined()) } });
    const { peer } = await connect(
      implement(c, { find: () => undefined }),
      c,
      false
    );
    await expect(peer.call.find()).resolves.toBeNull();
  });

  it('a null that the schema refuses either way is an invalid result', async () => {
    const callee = defineContract({ n: { result: z.null() } });
    const caller = defineContract({ n: { result: z.number() } });
    const { peer } = await connect(
      implement(callee, { n: () => null }),
      caller,
      true
    );
    await expect(peer.call.n()).rejects.toMatchObject({
      name: 'IwpcInvalidResultError'
    });
  });
});
