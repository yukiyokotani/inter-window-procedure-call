import { describe, expect, it } from 'vitest';

import {
  ErrorCode,
  ReservedMethod,
  createEpoch,
  failure,
  isReservedMethod,
  notification,
  parseMessage,
  request,
  success
} from './index';

function invalidWith(data: unknown, id: string | number | null = null) {
  const r = parseMessage(data);
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('unreachable');
  expect(r.error.code).toBe(-32600);
  expect(r.error.id).toBe(id);
}

describe('builders', () => {
  it('omit params and data when undefined', () => {
    expect(request(1, 'm')).toEqual({ jsonrpc: '2.0', id: 1, method: 'm' });
    expect('params' in request(1, 'm')).toBe(false);
    expect('params' in notification('m')).toBe(false);
    expect('data' in failure(1, -1, 'x').error).toBe(false);
  });

  it('carry params, result and data', () => {
    expect(request('a', 'm', [1])).toEqual({
      jsonrpc: '2.0',
      id: 'a',
      method: 'm',
      params: [1]
    });
    expect(notification('m', { a: 1 }).params).toEqual({ a: 1 });
    expect(success(1, undefined)).toHaveProperty('result', undefined);
    expect(failure(null, -32000, 'boom', { name: 'E' }).error.data).toEqual({
      name: 'E'
    });
  });
});

describe('reserved methods', () => {
  it('recognises the $/ prefix', () => {
    for (const m of Object.values(ReservedMethod)) {
      expect(isReservedMethod(m)).toBe(true);
    }
    expect(isReservedMethod('$/other')).toBe(true);
    expect(isReservedMethod('add')).toBe(false);
    expect(isReservedMethod('a$/b')).toBe(false);
  });

  it('exposes the error codes from the design', () => {
    expect(ErrorCode.HandlerError).toBe(-32000);
    expect(ErrorCode.Cancelled).toBe(-32001);
    expect(ErrorCode.InvalidRequest).toBe(-32600);
  });
});

describe('parseMessage: valid messages', () => {
  it('parses a request', () => {
    const r = parseMessage(request('e:1', 'add', { a: 1 }));
    expect(r).toEqual({
      ok: true,
      message: {
        kind: 'request',
        jsonrpc: '2.0',
        id: 'e:1',
        method: 'add',
        params: { a: 1 }
      }
    });
  });

  it('parses a request without params', () => {
    const r = parseMessage({ jsonrpc: '2.0', id: 0, method: 'ping' });
    expect(r.ok && r.message.kind === 'request' && 'params' in r.message).toBe(
      false
    );
    expect(r.ok).toBe(true);
  });

  it('parses a notification with array params', () => {
    expect(parseMessage(notification('log', [1, 2]))).toEqual({
      ok: true,
      message: {
        kind: 'notification',
        jsonrpc: '2.0',
        method: 'log',
        params: [1, 2]
      }
    });
  });

  it('parses a success, including an undefined result', () => {
    expect(parseMessage(success(3, 'x'))).toMatchObject({
      ok: true,
      message: { kind: 'success', id: 3, result: 'x' }
    });
    expect(
      parseMessage({ jsonrpc: '2.0', id: 3, result: undefined })
    ).toMatchObject({ ok: true, message: { kind: 'success', id: 3 } });
    expect(parseMessage(success(3, null))).toMatchObject({
      ok: true,
      message: { kind: 'success', result: null }
    });
  });

  it('parses a failure with and without id and data', () => {
    expect(parseMessage(failure('a', -32000, 'boom', { name: 'E' }))).toEqual({
      ok: true,
      message: {
        kind: 'failure',
        jsonrpc: '2.0',
        id: 'a',
        error: { code: -32000, message: 'boom', data: { name: 'E' } }
      }
    });
    const r = parseMessage(failure(null, -32600, 'bad'));
    expect(r).toMatchObject({
      ok: true,
      message: { kind: 'failure', id: null }
    });
  });

  it('tolerates unknown keys and does not copy them', () => {
    const r = parseMessage({ ...request(1, 'm'), extra: 1 });
    expect(r.ok && 'extra' in r.message).toBe(false);
    expect(r.ok).toBe(true);
  });

  it('accepts string ids, finite numbers and fractional ids', () => {
    for (const id of ['', 'x', 0, -1, 1.5]) {
      expect(parseMessage(request(id, 'm')).ok).toBe(true);
    }
  });

  it('passes payloads through by reference and returns a fresh object', () => {
    const params = { a: { b: 1 } };
    const input = request(1, 'm', params);
    const r = parseMessage(input);
    if (!r.ok || r.message.kind !== 'request') throw new Error('unreachable');
    expect(r.message).not.toBe(input);
    expect(r.message.params).toBe(params);
    const data = { x: 1 };
    const f = parseMessage(failure(1, -1, 'm', data));
    if (!f.ok || f.message.kind !== 'failure') throw new Error('unreachable');
    expect(f.message.error.data).toBe(data);
  });
});

describe('parseMessage: rejections', () => {
  it('rejects non-objects', () => {
    for (const v of [
      null,
      undefined,
      1,
      'x',
      true,
      Symbol('s'),
      10n,
      () => 1
    ]) {
      invalidWith(v);
    }
  });

  it('rejects batches', () => {
    invalidWith([]);
    invalidWith([request(1, 'm')]);
  });

  it('rejects a wrong or missing jsonrpc value', () => {
    invalidWith({ jsonrpc: '1.0', id: 1, method: 'm' }, 1);
    invalidWith({ id: 1, method: 'm' }, 1);
    invalidWith({ jsonrpc: 2, id: 1, result: 1 }, 1);
  });

  it('rejects a non-string method but keeps the id', () => {
    invalidWith({ jsonrpc: '2.0', id: 1, method: 5 }, 1);
  });

  it('rejects results and errors on a method call', () => {
    invalidWith({ jsonrpc: '2.0', id: 1, method: 'm', result: 1 }, 1);
    invalidWith({ jsonrpc: '2.0', id: 1, method: 'm', error: {} }, 1);
  });

  it('rejects both result and error, or neither', () => {
    invalidWith(
      { jsonrpc: '2.0', id: 1, result: 1, error: { code: 1, message: 'x' } },
      1
    );
    invalidWith({ jsonrpc: '2.0', id: 1 }, 1);
    invalidWith({ jsonrpc: '2.0' });
  });

  it('rejects non-finite and exotic ids', () => {
    for (const id of [NaN, Infinity, -Infinity]) {
      invalidWith({ jsonrpc: '2.0', id, method: 'm' });
      invalidWith({ jsonrpc: '2.0', id, result: 1 });
    }
    for (const id of [null, {}, [], true, 1n]) {
      invalidWith({ jsonrpc: '2.0', id, method: 'm' });
      invalidWith({ jsonrpc: '2.0', id, result: 1 });
    }
  });

  it('rejects a success without id', () => {
    invalidWith({ jsonrpc: '2.0', result: 1 });
  });

  it('rejects a failure without id key, or with a bad id', () => {
    invalidWith({ jsonrpc: '2.0', error: { code: 1, message: 'x' } });
    invalidWith({ jsonrpc: '2.0', id: {}, error: { code: 1, message: 'x' } });
  });

  it('rejects primitive, null and malformed params', () => {
    for (const params of [1, 'x', true, null]) {
      invalidWith({ jsonrpc: '2.0', id: 1, method: 'm', params }, 1);
      invalidWith({ jsonrpc: '2.0', method: 'm', params });
    }
  });

  it('rejects malformed error objects', () => {
    for (const error of [
      null,
      1,
      [],
      {},
      { code: 1 },
      { message: 'x' },
      { code: '1', message: 'x' },
      { code: 1.5, message: 'x' },
      { code: NaN, message: 'x' },
      { code: 1, message: 2 }
    ]) {
      invalidWith({ jsonrpc: '2.0', id: 1, error }, 1);
    }
  });
});

describe('parseMessage: hostile inputs', () => {
  it('survives a throwing getter, reporting a safely read id', () => {
    const input = {
      jsonrpc: '2.0',
      id: 7,
      get method(): string {
        throw new Error('boom');
      }
    };
    invalidWith(input, 7);
  });

  it('does not report an id read from a throwing getter', () => {
    const input = {
      get id(): string {
        throw new Error('boom');
      }
    };
    invalidWith(input);
  });

  it('survives a Proxy whose traps throw', () => {
    const trap = (): never => {
      throw new Error('trap');
    };
    const proxy = new Proxy(
      {},
      {
        get: trap,
        has: trap,
        ownKeys: trap,
        getOwnPropertyDescriptor: trap,
        getPrototypeOf: trap
      }
    );
    invalidWith(proxy);
  });

  it('survives a revoked Proxy', () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    invalidWith(proxy);
  });

  it('survives a Proxy whose has trap throws but get works', () => {
    const proxy = new Proxy(
      { jsonrpc: '2.0', id: 1 },
      {
        has(): boolean {
          throw new Error('has');
        }
      }
    );
    invalidWith(proxy, 1);
  });

  it('handles cyclic objects', () => {
    const a: Record<string, unknown> = { jsonrpc: '2.0', id: 1, method: 'm' };
    a['params'] = a;
    expect(parseMessage(a).ok).toBe(true);
    const b: Record<string, unknown> = { jsonrpc: '2.0', id: 1 };
    b['self'] = b;
    invalidWith(b, 1);
  });

  it('reads each property at most once', () => {
    const reads: Record<string, number> = {};
    const source: Record<string, unknown> = {
      jsonrpc: '2.0',
      id: 1,
      method: 'm',
      params: [1]
    };
    const proxy = new Proxy(source, {
      get(target, key) {
        const k = String(key);
        reads[k] = (reads[k] ?? 0) + 1;
        return target[k];
      }
    });
    expect(parseMessage(proxy).ok).toBe(true);
    for (const count of Object.values(reads))
      expect(count).toBeLessThanOrEqual(1);

    const errReads: Record<string, number> = {};
    const err = new Proxy(
      { code: 1, message: 'x', data: 1 },
      {
        get(target, key) {
          const k = String(key);
          errReads[k] = (errReads[k] ?? 0) + 1;
          return Reflect.get(target, key);
        }
      }
    );
    expect(parseMessage({ jsonrpc: '2.0', id: 1, error: err }).ok).toBe(true);
    for (const count of Object.values(errReads)) {
      expect(count).toBeLessThanOrEqual(1);
    }
  });

  // #82 finding 24.
  describe('own properties only, each touched once, result and error alike', () => {
    /** Counts every trap that can observe a key. */
    function counting<T extends object>(target: T) {
      const touched: Record<string, number> = {};
      const count = (key: string | symbol): void => {
        const k = String(key);
        touched[k] = (touched[k] ?? 0) + 1;
      };
      const proxy = new Proxy(target, {
        get(t, key) {
          count(key);
          return Reflect.get(t, key);
        },
        has(t, key) {
          count(key);
          return Reflect.has(t, key);
        },
        getOwnPropertyDescriptor(t, key) {
          count(key);
          return Reflect.getOwnPropertyDescriptor(t, key);
        }
      });
      return { proxy, touched };
    }

    it.each([
      [
        'a success with an undefined result',
        { jsonrpc: '2.0', id: 1, result: undefined },
        true
      ],
      ['a success', { jsonrpc: '2.0', id: 1, result: 1 }, true],
      [
        'a failure',
        { jsonrpc: '2.0', id: 1, error: { code: 1, message: 'x' } },
        true
      ],
      ['a request', { jsonrpc: '2.0', id: 1, method: 'm', params: [1] }, true],
      ['a notification', { jsonrpc: '2.0', method: 'm' }, true],
      ['nothing valid', { jsonrpc: '2.0', id: 1 }, false]
    ])('touches no key of %s more than once', (_name, message, ok) => {
      const { proxy, touched } = counting(message);
      expect(parseMessage(proxy).ok).toBe(ok);
      expect(Object.entries(touched).filter(([, n]) => n > 1)).toEqual([]);
    });

    it('touches no key of an error object more than once', () => {
      const { proxy, touched } = counting({ code: 1, message: 'x', data: 1 });
      expect(parseMessage({ jsonrpc: '2.0', id: 1, error: proxy }).ok).toBe(
        true
      );
      expect(Object.entries(touched).filter(([, n]) => n > 1)).toEqual([]);
    });

    it('ignores keys on the prototype chain', () => {
      // The whole message inherited: not a message.
      invalidWith(Object.create({ jsonrpc: '2.0', id: 1, method: 'm' }));
      // An inherited `result` does not make a response...
      const inheritedResult = Object.assign(Object.create({ result: 1 }), {
        jsonrpc: '2.0',
        id: 1
      }) as unknown;
      invalidWith(inheritedResult, 1);
      // ...and does not spoil a request, nor does an inherited `error`.
      const request = Object.assign(
        Object.create({ result: 1, error: { code: 1, message: 'x' } }),
        { jsonrpc: '2.0', id: 1, method: 'm' }
      ) as unknown;
      expect(parseMessage(request)).toMatchObject({
        ok: true,
        message: { kind: 'request', id: 1, method: 'm' }
      });
      // An inherited `code` / `message` is not an error object's.
      invalidWith(
        {
          jsonrpc: '2.0',
          id: 1,
          error: Object.create({ code: 1, message: 'x' }) as unknown
        },
        1
      );
    });

    it('is not misled by keys on Object.prototype', () => {
      const proto = Object.prototype as Record<string, unknown>;
      proto['result'] = 1;
      proto['method'] = 'm';
      try {
        invalidWith({ jsonrpc: '2.0', id: 1 }, 1);
        expect(
          parseMessage({
            jsonrpc: '2.0',
            id: 1,
            error: { code: 1, message: 'x' }
          })
        ).toMatchObject({ ok: true, message: { kind: 'failure' } });
      } finally {
        delete proto['result'];
        delete proto['method'];
      }
    });

    it('a present key counts whatever its value: both result and error is invalid', () => {
      invalidWith(
        { jsonrpc: '2.0', id: 1, result: undefined, error: undefined },
        1
      );
      invalidWith({ jsonrpc: '2.0', id: 1, result: 1, error: undefined }, 1);
      invalidWith(
        {
          jsonrpc: '2.0',
          id: 1,
          result: undefined,
          error: { code: 1, message: 'x' }
        },
        1
      );
      invalidWith(
        { jsonrpc: '2.0', id: 1, result: 1, error: { code: 1, message: 'x' } },
        1
      );
    });

    it('a method call with a result key or an error key is invalid, alike', () => {
      for (const extra of [
        { result: undefined },
        { error: undefined },
        { result: 1 },
        { error: { code: 1, message: 'x' } }
      ]) {
        expect(
          parseMessage({ jsonrpc: '2.0', id: 1, method: 'm', ...extra })
        ).toMatchObject({ ok: false, error: { id: 1, request: true } });
      }
    });

    it('an error key with an undefined value is a malformed failure', () => {
      invalidWith({ jsonrpc: '2.0', id: 1, error: undefined }, 1);
    });

    it('reads an own accessor once', () => {
      let reads = 0;
      const message = {
        jsonrpc: '2.0',
        id: 1,
        get result() {
          reads++;
          return reads;
        }
      };
      expect(parseMessage(message)).toMatchObject({
        ok: true,
        message: { kind: 'success', result: 1 }
      });
      expect(reads).toBe(1);
    });
  });

  it('never touches the input after returning', () => {
    let live = true;
    const input = new Proxy(
      { jsonrpc: '2.0', id: 1, method: 'm' },
      {
        get(target, key) {
          if (!live) throw new Error('touched after parse');
          return Reflect.get(target, key);
        }
      }
    );
    const r = parseMessage(input);
    live = false;
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.message).toMatchObject({ id: 1, method: 'm' });
  });

  it('never throws and always returns a result for generated junk', () => {
    const atoms: unknown[] = [
      undefined,
      null,
      0,
      -0,
      1.5,
      NaN,
      Infinity,
      '',
      '2.0',
      'm',
      true,
      10n,
      Symbol('s'),
      [],
      [1],
      {},
      { code: 1, message: 'x' },
      new Date(0),
      new Map(),
      () => 1
    ];
    const keys = ['jsonrpc', 'id', 'method', 'params', 'result', 'error', 'x'];
    let seed = 1;
    const rand = (n: number): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed % n;
    };
    const junk: unknown[] = [...atoms];
    for (let i = 0; i < 3000; i++) {
      const o: Record<string, unknown> = {};
      for (const k of keys) {
        if (rand(3) !== 0) o[k] = atoms[rand(atoms.length)];
      }
      if (rand(2) === 0) o['jsonrpc'] = '2.0';
      junk.push(o);
    }
    for (const value of junk) {
      let r: ReturnType<typeof parseMessage> | undefined;
      expect(() => {
        r = parseMessage(value);
      }).not.toThrow();
      expect(r).toBeDefined();
      if (r && !r.ok) {
        expect(r.error.code).toBe(-32600);
        const id = r.error.id;
        expect(
          id === null ||
            typeof id === 'string' ||
            (typeof id === 'number' && Number.isFinite(id))
        ).toBe(true);
      }
    }
  });
});

describe('ids', () => {
  it('creates distinct epochs', () => {
    const a = createEpoch();
    expect(a).not.toBe(createEpoch());
    expect(a.length).toBeGreaterThan(0);
  });
});

describe('ParseFailure.request', () => {
  const failureOf = (data: unknown) => {
    const r = parseMessage(data);
    if (r.ok) throw new Error('expected a parse failure');
    return r.error;
  };

  it('is true when the invalid message has a method', () => {
    expect(failureOf({ jsonrpc: '1.0', id: 1, method: 'm' }).request).toBe(
      true
    );
    expect(failureOf({ jsonrpc: '2.0', id: 1, method: 5 }).request).toBe(true);
    expect(failureOf({ jsonrpc: '2.0', method: 'm', params: 1 }).request).toBe(
      true
    );
    expect(
      failureOf({ jsonrpc: '2.0', id: 1, method: 'm', result: 1 }).request
    ).toBe(true);
    expect(failureOf({ jsonrpc: '2.0', id: null, method: 'm' }).request).toBe(
      true
    );
  });

  it('is false for response-shaped and non-object messages', () => {
    expect(failureOf({ jsonrpc: '2.0', id: 1 }).request).toBe(false);
    expect(failureOf({ jsonrpc: '2.0', result: 1 }).request).toBe(false);
    expect(failureOf({ jsonrpc: '2.0', id: 1, error: 'x' }).request).toBe(
      false
    );
    expect(failureOf(null).request).toBe(false);
    expect(failureOf('x').request).toBe(false);
    expect(failureOf([{ jsonrpc: '2.0', method: 'm' }]).request).toBe(false);
  });

  it('is false when reading method throws', () => {
    const hostile = {
      jsonrpc: '2.0',
      id: 1,
      get method(): never {
        throw new Error('boom');
      }
    };
    const error = failureOf(hostile);
    expect(error.request).toBe(false);
    expect(error.id).toBe(1);
  });
});
