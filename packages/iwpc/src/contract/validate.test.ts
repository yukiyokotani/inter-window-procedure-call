import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import type { StandardSchemaV1 } from './standardSchema';
import { validate } from './validate';

function fake(validateFn: () => unknown): StandardSchemaV1<unknown, unknown> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: validateFn as StandardSchemaV1['~standard']['validate']
    }
  };
}

describe('validate', () => {
  it('accepts valid values (valibot and zod)', async () => {
    expect(await validate(v.number(), 1)).toEqual({ ok: true, value: 1 });
    expect(await validate(z.number(), 1)).toEqual({ ok: true, value: 1 });
  });

  it('returns the transformed output', async () => {
    const vb = v.pipe(v.string(), v.transform(Number));
    const zd = z.string().transform(Number);
    expect(await validate(vb, '42')).toEqual({ ok: true, value: 42 });
    expect(await validate(zd, '42')).toEqual({ ok: true, value: 42 });
  });

  it('reports issues with plain string/number paths', async () => {
    const vb = await validate(v.object({ a: v.array(v.number()) }), {
      a: [1, 'x']
    });
    const zd = await validate(z.object({ a: z.array(z.number()) }), {
      a: [1, 'x']
    });
    for (const result of [vb, zd]) {
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.path).toEqual(['a', 1]);
      expect(typeof result.issues[0]?.message).toBe('string');
      expect(structuredClone(result.issues)).toEqual(result.issues);
    }
  });

  it('omits path for root issues', async () => {
    const result = await validate(v.string(), 1);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]).not.toHaveProperty('path');
  });

  it('normalises PathSegment and symbol keys', async () => {
    const sym = Symbol('s');
    const result = await validate(
      fake(() => ({
        issues: [{ message: 'm', path: [{ key: 'a' }, 2, { key: 3 }, sym] }]
      })),
      null
    );
    expect(result).toEqual({
      ok: false,
      issues: [{ message: 'm', path: ['a', 2, 3, 'Symbol(s)'] }]
    });
  });

  it('handles async schemas', async () => {
    const vb = v.pipeAsync(
      v.string(),
      v.checkAsync(async (s) => s === 'ok', 'not ok')
    );
    expect(await validate(vb, 'ok')).toEqual({ ok: true, value: 'ok' });
    const bad = await validate(vb, 'no');
    expect(bad).toEqual({ ok: false, issues: [{ message: 'not ok' }] });

    const zd = z.string().refine(async (s) => s === 'ok');
    expect(await validate(zd, 'ok')).toEqual({ ok: true, value: 'ok' });
    expect((await validate(zd, 'no')).ok).toBe(false);
  });

  it('treats a throwing schema as a failed validation', async () => {
    const result = await validate(
      fake(() => {
        throw new Error('boom');
      }),
      1
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.message).toContain('boom');
  });

  it('treats a rejecting schema as a failed validation', async () => {
    const result = await validate(
      fake(() => Promise.reject(new Error('nope'))),
      1
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0]?.message).toContain('nope');
  });

  it('handles a throw of a non-Error', async () => {
    const result = await validate(
      fake(() => {
        // eslint-disable-next-line @typescript-eslint/no-throw-literal
        throw 'str';
      }),
      1
    );
    expect(result.ok).toBe(false);
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'x'],
    ['empty object', {}],
    ['empty issues', { issues: [] }],
    ['non-array issues', { issues: 'bad' }]
  ])('treats a malformed result (%s) as failure', async (_name, returned) => {
    const result = await validate(
      fake(() => returned),
      1
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('malformed');
    }
  });

  it('normalises malformed issue entries', async () => {
    const result = await validate(
      fake(() => ({ issues: [{ message: 5 }, 'text', null] })),
      1
    );
    expect(result).toEqual({
      ok: false,
      issues: [
        { message: 'Invalid value' },
        { message: 'text' },
        { message: 'null' }
      ]
    });
  });
});
