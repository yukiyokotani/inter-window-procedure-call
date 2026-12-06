import * as v from 'valibot';
import { describe, expect, it } from 'vitest';

import type { ContractDefinition } from './contract';
import { createIwpc } from './iwpc';
import { createMemoryTransportPair } from './transport';

/**
 * `remote` that never went through `defineContract` (a JavaScript caller, or
 * a cast) is checked at run time before anything starts (#60).
 */

const raw = (value: unknown): ContractDefinition => value as ContractDefinition;

describe("a 'remote' that is not a valid contract", () => {
  it('connect() rejects with a TypeError naming the problem', async () => {
    const iwpc = createIwpc(window);
    const [a] = createMemoryTransportPair();
    const sent: unknown[] = [];
    const spy = {
      ...a,
      send: (m: unknown, t?: Transferable[]) => {
        sent.push(m);
        a.send(m as never, t);
      }
    };
    await expect(
      iwpc.connect(spy, {
        remote: raw({ get: { result: 'not a schema' } }),
        role: 'child'
      })
    ).rejects.toThrow(
      /^connect\(\): 'remote' is not a valid contract: .*'get'/
    );
    expect(sent).toEqual([]);
    iwpc.dispose();
  });

  it.each([
    [
      'an unknown key',
      { get: { result: v.number(), retry: 1 } },
      /unknown key 'retry'/
    ],
    ['a reserved name', { '$/ping': {} }, /reserved/],
    ['no object at all', undefined, /expects an object/]
  ])('connect() refuses %s', async (_, remote, message) => {
    const iwpc = createIwpc(window);
    const [a] = createMemoryTransportPair();
    await expect(
      iwpc.connect(a, { remote: raw(remote), role: 'parent' })
    ).rejects.toThrow(message);
    iwpc.dispose();
  });

  it('open() rejects before it opens a window', async () => {
    const opened: unknown[] = [];
    const host = Object.create(window, {
      open: { value: (...args: unknown[]) => (opened.push(args), null) }
    }) as Window;
    const iwpc = createIwpc(host);
    await expect(
      iwpc.open('/child/', { remote: raw({ get: { result: 1 } }) })
    ).rejects.toThrow(/^open\(\): 'remote' is not a valid contract/);
    expect(opened).toEqual([]);
    iwpc.dispose();
  });

  it('attach() and parent() reject too', async () => {
    const iwpc = createIwpc(window);
    await expect(
      iwpc.attach(window, { remote: raw({ get: { params: 3 } }) })
    ).rejects.toThrow(/^attach\(\): 'remote' is not a valid contract/);
    await expect(
      iwpc.parent({ remote: raw({ get: { params: 3 } }) })
    ).rejects.toThrow(/^parent\(\): 'remote' is not a valid contract/);
    iwpc.dispose();
  });

  it('a contract from defineContract, or an equivalent plain object, is accepted', async () => {
    const parentIwpc = createIwpc(window);
    const childIwpc = createIwpc(window);
    const [a, b] = createMemoryTransportPair();
    const plain = raw({ get: { result: v.number() } });
    const p = parentIwpc.connect(a, { remote: plain, role: 'parent' });
    const c = childIwpc.connect(b, { remote: raw({}), role: 'child' });
    await expect(Promise.all([p, c])).resolves.toHaveLength(2);
    parentIwpc.dispose();
    childIwpc.dispose();
  });
});

describe("a 'serve' or bus contract that is not valid", () => {
  it('createIwpc() throws for a hand-made serve with a missing handler', () => {
    expect(() =>
      createIwpc(window, {
        serve: {
          contract: raw({ get: { result: v.number() } }),
          handlers: {}
        } as never
      })
    ).toThrow(
      /^createIwpc\(\): 'serve' is not a valid implementation: Missing handler for contract method 'get'/
    );
  });

  it('createIwpc() throws for a serve that is not an implementation', () => {
    expect(() => createIwpc(window, { serve: 42 as never })).toThrow(
      /'serve' is not a valid implementation/
    );
  });

  it('bus() throws for a contract with an unknown key', () => {
    const iwpc = createIwpc(window);
    expect(() =>
      iwpc.bus(
        'remote-check',
        raw({ tick: { params: v.object({}), x: 1 } }) as never
      )
    ).toThrow(
      /^bus\(\): 'contract' is not a valid contract: .*unknown key 'x'/
    );
    iwpc.dispose();
  });
});
