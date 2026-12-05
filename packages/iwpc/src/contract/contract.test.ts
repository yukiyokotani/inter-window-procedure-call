import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { defineContract, implement, isStandardSchema } from './contract';
import type { HandlerContext } from './contract';
import { validate } from './validate';

const ctx = (): HandlerContext => ({
  signal: new AbortController().signal,
  peer: { state: 'connected', close: () => {} }
});

describe('defineContract', () => {
  it('returns a frozen contract with the same entries', () => {
    const add = { params: z.object({ a: z.number() }), result: z.number() };
    const contract = defineContract({
      add,
      ping: { result: v.literal('pong') },
      log: { params: v.object({ line: v.string() }) }
    });
    expect(Object.keys(contract)).toEqual(['add', 'ping', 'log']);
    expect(contract.add.params).toBe(add.params);
    expect(Object.isFrozen(contract)).toBe(true);
    expect(Object.isFrozen(contract.add)).toBe(true);
  });

  it('does not alias the caller’s definition objects', () => {
    const entry = { result: v.string() };
    const contract = defineContract({ a: entry });
    expect(contract.a).not.toBe(entry);
    expect(Object.isFrozen(entry)).toBe(false);
  });

  it('accepts an empty contract', () => {
    expect(defineContract({})).toEqual({});
  });

  it('rejects reserved and empty method names', () => {
    // @ts-expect-error reserved prefix
    expect(() => defineContract({ '$/cancel': {} })).toThrow(TypeError);
    // @ts-expect-error empty name
    expect(() => defineContract({ '': {} })).toThrow(TypeError);
    // @ts-expect-error reserved prefix
    expect(() => defineContract({ '$/x': {} })).toThrow(/reserved/);
  });

  it('allows names that merely contain a dollar or slash', () => {
    expect(() =>
      defineContract({ $a: {}, 'a/b': {}, 'x$/y': {} })
    ).not.toThrow();
  });

  it('rejects entries that are not Standard Schemas', () => {
    // @ts-expect-error not a schema
    expect(() => defineContract({ a: { params: {} } })).toThrow(TypeError);
    // @ts-expect-error not a schema
    expect(() => defineContract({ a: { result: () => 1 } })).toThrow(TypeError);
    expect(() =>
      defineContract({
        a: {
          // @ts-expect-error wrong version
          result: { '~standard': { version: 2, validate: () => ({}) } }
        }
      })
    ).toThrow(TypeError);
    expect(() =>
      // @ts-expect-error validate missing
      defineContract({ a: { result: { '~standard': { version: 1 } } } })
    ).toThrow(/Standard Schema/);
  });

  it('rejects non-object entries and unknown keys', () => {
    // @ts-expect-error entry must be an object
    expect(() => defineContract({ a: null })).toThrow(TypeError);
    // @ts-expect-error typo in key
    expect(() => defineContract({ a: { results: v.string() } })).toThrow(
      /unknown key 'results'/
    );
  });

  it('rejects a non-object definition', () => {
    // @ts-expect-error not an object
    expect(() => defineContract(null)).toThrow(TypeError);
  });

  it('keeps a "__proto__" method as plain data', () => {
    const def = JSON.parse('{"__proto__": {"result": null}}') as never;
    expect(() => defineContract(def)).toThrow(TypeError);
  });

  it('treats an explicit undefined result as a notification', () => {
    const contract = defineContract({ n: { result: undefined } });
    expect(Object.keys(contract)).toEqual(['n']);
  });
});

describe('isStandardSchema', () => {
  it('recognises zod and valibot schemas', () => {
    expect(isStandardSchema(z.string())).toBe(true);
    expect(isStandardSchema(v.string())).toBe(true);
    expect(isStandardSchema(null)).toBe(false);
    expect(isStandardSchema({ '~standard': null })).toBe(false);
  });
});

describe('implement', () => {
  const contract = defineContract({
    double: { params: v.object({ n: v.number() }), result: v.number() },
    log: { params: v.object({ line: v.string() }) }
  });

  it('pairs contract and handlers', () => {
    const handlers = {
      double: ({ n }: { n: number }) => n * 2,
      log: () => undefined
    };
    const impl = implement(contract, handlers);
    expect(impl.contract).toBe(contract);
    expect(impl.handlers).toBe(handlers);
  });

  it('throws on a missing or extra handler', () => {
    // @ts-expect-error log missing
    expect(() => implement(contract, { double: () => 1 })).toThrow(
      /Missing handler for contract method 'log'/
    );
    expect(() =>
      implement(contract, {
        double: () => 1,
        log: () => undefined,
        // @ts-expect-error extra handler
        extra: () => 1
      })
    ).toThrow(/'extra'/);
  });

  it('handlers see the output type of a transforming schema', async () => {
    const c = defineContract({
      parse: {
        params: z.object({ n: z.string().transform(Number) }),
        result: z.number().transform(String)
      }
    });
    const impl = implement(c, { parse: ({ n }) => n + 1 });
    const params = await validate(c.parse.params, { n: '4' });
    expect(params.ok && impl.handlers.parse(params.value, ctx())).toBe(5);
    const result = await validate(
      c.parse.result,
      await impl.handlers.parse({ n: 4 }, ctx())
    );
    expect(result).toEqual({ ok: true, value: '5' });
  });
});
