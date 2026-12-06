import { createIwpc, defineContract, implement } from '@silurus/iwpc';
import { createMemoryTransportPair } from '@silurus/iwpc/testing';
import * as v from 'valibot';
import { expect, test } from 'vitest';

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  }
});
const noApi = defineContract({});

test('a handler is called through the contract, validation included', async () => {
  // Two ends of an in-memory pipe: no windows, no timers to wait for.
  const [parentEnd, childEnd] = createMemoryTransportPair();

  const child = createIwpc(window, {
    serve: implement(api, { add: ({ a, b }) => a + b })
  });
  const parent = createIwpc(window);

  const [peer] = await Promise.all([
    parent.connect(parentEnd, { remote: api, role: 'parent' }),
    child.connect(childEnd, { remote: noApi, role: 'child' })
  ]);

  await expect(peer.call.add({ a: 1, b: 2 })).resolves.toBe(3);
  // The receiver validates: the handler never sees this.
  await expect(
    peer.call.add({ a: 1, b: 'two' as unknown as number })
  ).rejects.toMatchObject({ name: 'IwpcInvalidParamsError' });

  parent.dispose();
  child.dispose();
});
