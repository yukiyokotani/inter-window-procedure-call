import { afterEach, describe, expect, it } from 'vitest';

import { createMemoryTransportPair } from './memory';
import { IwpcTransportError } from './transport';

const flush = (): Promise<void> => Promise.resolve().then(() => undefined);

describe('memory transport', () => {
  const closers: Array<() => void> = [];
  const make = (options?: Parameters<typeof createMemoryTransportPair>[0]) => {
    const pair = createMemoryTransportPair(options);
    closers.push(
      () => pair[0].close(),
      () => pair[1].close()
    );
    return pair;
  };
  afterEach(() => closers.splice(0).forEach((c) => c()));

  it('delivers on a microtask, not synchronously', async () => {
    const [a, b] = make();
    const got: unknown[] = [];
    b.onMessage((d) => got.push(d));
    a.send(1);
    expect(got).toEqual([]);
    await flush();
    expect(got).toEqual([1]);
  });

  it('clones by default and can be told not to', async () => {
    const payload = { x: 1 };
    const [a, b] = make();
    const got: unknown[] = [];
    b.onMessage((d) => got.push(d));
    a.send(payload);
    await flush();
    expect(got[0]).toEqual(payload);
    expect(got[0]).not.toBe(payload);
    expect(() => a.send(() => 1)).toThrow(IwpcTransportError);

    const [c, d] = make({ clone: false });
    const raw: unknown[] = [];
    d.onMessage((m) => raw.push(m));
    c.send(payload);
    await flush();
    expect(raw[0]).toBe(payload);
  });

  it('holds, then drops, duplicates, reorders and delivers specific messages', () => {
    const pair = make({ hold: true });
    const [a, b] = pair;
    const { control } = pair;
    const got: unknown[] = [];
    b.onMessage((d) => got.push(d));
    for (const v of ['m1', 'm2', 'm3', 'm4']) a.send(v);
    const ids = control.pending('a->b').map((p) => p.id);
    expect(control.pending('a->b').map((p) => p.data)).toEqual([
      'm1',
      'm2',
      'm3',
      'm4'
    ]);
    expect(control.pending('b->a')).toEqual([]);
    expect(got).toEqual([]);

    control.drop('a->b', ids[1] ?? -1);
    const copy = control.duplicate('a->b', ids[0] ?? -1);
    control.reorder('a->b', [ids[3] ?? -1]);
    expect(control.pending('a->b').map((p) => p.data)).toEqual([
      'm4',
      'm1',
      'm1',
      'm3'
    ]);
    expect(control.deliver('a->b', copy)).toBe(true);
    expect(got).toEqual(['m1']);
    control.release();
    expect(got).toEqual(['m1', 'm4', 'm1', 'm3']);
    expect(() => control.deliver('a->b', copy)).toThrow();
  });

  it('release() returns to automatic delivery', async () => {
    const pair = make({ hold: true });
    const got: unknown[] = [];
    pair[1].onMessage((d) => got.push(d));
    pair[0].send(1);
    pair.control.release();
    pair[0].send(2);
    await flush();
    expect(got).toEqual([1, 2]);
  });

  it('discards held messages addressed to a closed side', () => {
    const pair = make({ hold: true });
    const got: unknown[] = [];
    pair[1].onMessage((d) => got.push(d));
    pair[0].send(1);
    pair[1].close();
    expect(pair.control.pending('a->b')).toEqual([]);
    pair.control.release();
    expect(got).toEqual([]);
  });

  it('silentClose: the peer is not told and sends vanish', async () => {
    const [a, b] = make({ silentClose: true });
    let closed = 0;
    b.onClose(() => closed++);
    a.close();
    await flush();
    await flush();
    expect(closed).toBe(0);
    expect(b.closed).toBe(false);
    expect(() => b.send(1)).not.toThrow();
  });
});
