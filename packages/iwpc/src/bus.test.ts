import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';

import { createBus } from './bus';
import { defineContract } from './contract';
import { IwpcDisposedError, IwpcTransportError } from './errors';
import type { IwpcProtocolError } from './errors';
import { createIwpc } from './iwpc';

const events = defineContract({
  counterChanged: { params: v.object({ value: v.number() }) },
  reset: {}
});

const closers: Array<() => void> = [];
afterEach(() => closers.splice(0).forEach((close) => close()));

function bus(name: string, errors?: IwpcProtocolError[]) {
  const b = createBus(
    name,
    events,
    errors === undefined ? undefined : (e) => errors.push(e)
  );
  closers.push(() => b.close());
  return b;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

describe('bus', () => {
  it('delivers validated notifications to other buses of the same name, not to itself', async () => {
    const name = crypto.randomUUID();
    const a = bus(name);
    const b = bus(name);
    const c = bus(`${name}-other`);
    const seenA: unknown[] = [];
    const seenB: unknown[] = [];
    const seenC: unknown[] = [];
    a.on.counterChanged((p) => seenA.push(p));
    b.on.counterChanged((p) => seenB.push(p));
    c.on.counterChanged((p) => seenC.push(p));
    b.on.reset((p) => seenB.push(['reset', p]));
    a.emit.counterChanged({ value: 3 });
    a.emit.reset();
    await settle();
    expect(seenA).toEqual([]);
    expect(seenB).toEqual([{ value: 3 }, ['reset', undefined]]);
    expect(seenC).toEqual([]);
  });

  it('drops and reports invalid inbound payloads', async () => {
    const name = crypto.randomUUID();
    const errors: IwpcProtocolError[] = [];
    const receiver = bus(name, errors);
    const seen: unknown[] = [];
    receiver.on.counterChanged((p) => seen.push(p));
    const raw = new BroadcastChannel(`iwpc-bus:${name}`);
    closers.push(() => raw.close());
    raw.postMessage({
      jsonrpc: '2.0',
      method: 'counterChanged',
      params: { value: 'x' }
    });
    raw.postMessage({ jsonrpc: '2.0', method: 'reset', params: { extra: 1 } });
    raw.postMessage({ jsonrpc: '2.0', method: 'unknown' });
    raw.postMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'counterChanged',
      params: { value: 1 }
    });
    raw.postMessage({ jsonrpc: '2.0', method: '$/bye' });
    raw.postMessage('junk');
    await settle();
    expect(seen).toEqual([]);
    // Validation is asynchronous, so reports need not come in arrival order.
    expect(errors.map((e) => e.reason).sort()).toEqual([
      'invalidMessage',
      'invalidNotificationParams',
      'invalidNotificationParams',
      'unexpectedMessage',
      'unexpectedMessage',
      'unknownNotification'
    ]);
  });

  it('unsubscribes, and refuses to emit after close', async () => {
    const name = crypto.randomUUID();
    const a = bus(name);
    const b = bus(name);
    const seen: unknown[] = [];
    const off = b.on.counterChanged((p) => seen.push(p));
    off();
    a.emit.counterChanged({ value: 1 });
    await settle();
    expect(seen).toEqual([]);
    a.close();
    expect(() => a.emit.counterChanged({ value: 2 })).toThrow(
      IwpcDisposedError
    );
  });

  it('throws IwpcTransportError for a payload that cannot be cloned', () => {
    const a = bus(crypto.randomUUID());
    expect(() =>
      a.emit.counterChanged({ value: (() => 1) as unknown as number })
    ).toThrow(IwpcTransportError);
  });

  it('refuses params that are not an object or an array (#82, finding 25)', () => {
    const a = bus(crypto.randomUUID());
    expect(() =>
      a.emit.counterChanged(3 as unknown as { value: number })
    ).toThrow(TypeError);
  });

  it('refuses a contract with requests', () => {
    const withRequest = defineContract({ q: { result: v.number() } });
    expect(() => createBus('x', withRequest as never)).toThrow(TypeError);
  });

  it('is closed by iwpc.dispose()', async () => {
    const name = crypto.randomUUID();
    const iwpc = createIwpc(window);
    const mine = iwpc.bus(name, events);
    const other = bus(name);
    const seen: unknown[] = [];
    mine.on.counterChanged((p) => seen.push(p));
    iwpc.dispose();
    other.emit.counterChanged({ value: 1 });
    await settle();
    expect(seen).toEqual([]);
    expect(() => mine.emit.reset()).toThrow(IwpcDisposedError);
  });
});

describe('several bus() calls of one instance with one name (#82, finding 20)', () => {
  const loose = defineContract({
    counterChanged: { params: v.object({ value: v.number() }) }
  });
  const strict = defineContract({
    counterChanged: {
      params: v.object({ value: v.pipe(v.number(), v.minValue(10)) })
    },
    other: {}
  });

  it('share one channel: they do not hear each other, and each hears other windows', async () => {
    const name = crypto.randomUUID();
    const iwpc = createIwpc(window);
    closers.push(() => iwpc.dispose());
    const one = iwpc.bus(name, events);
    const two = iwpc.bus(name, events);
    const other = bus(name);
    const seen: unknown[] = [];
    one.on.counterChanged((p) => seen.push(['one', p]));
    two.on.counterChanged((p) => seen.push(['two', p]));
    one.emit.counterChanged({ value: 1 });
    await settle();
    expect(seen).toEqual([]);
    other.emit.counterChanged({ value: 2 });
    await settle();
    expect(seen).toEqual([
      ['one', { value: 2 }],
      ['two', { value: 2 }]
    ]);
  });

  it('each validates against its own contract; a method none knows is reported once', async () => {
    const name = crypto.randomUUID();
    const errors: IwpcProtocolError[] = [];
    const iwpc = createIwpc(window, { onProtocolError: (e) => errors.push(e) });
    closers.push(() => iwpc.dispose());
    const a = iwpc.bus(name, loose);
    const b = iwpc.bus(name, strict);
    const seen: unknown[] = [];
    a.on.counterChanged((p) => seen.push(['loose', p]));
    b.on.counterChanged((p) => seen.push(['strict', p]));
    const raw = new BroadcastChannel(`iwpc-bus:${name}`);
    closers.push(() => raw.close());
    raw.postMessage({
      jsonrpc: '2.0',
      method: 'counterChanged',
      params: { value: 3 }
    });
    raw.postMessage({ jsonrpc: '2.0', method: 'nobody' });
    raw.postMessage({ jsonrpc: '2.0', method: 'other' });
    await settle();
    expect(seen).toEqual([['loose', { value: 3 }]]);
    expect(errors.map((e) => e.reason).sort()).toEqual([
      'invalidNotificationParams',
      'unknownNotification'
    ]);
  });

  it('the channel stays open until the last of them closes', async () => {
    const name = crypto.randomUUID();
    const iwpc = createIwpc(window);
    closers.push(() => iwpc.dispose());
    const a = iwpc.bus(name, events);
    const b = iwpc.bus(name, events);
    const other = bus(name);
    const seen: unknown[] = [];
    b.on.reset(() => seen.push('b'));
    a.close();
    expect(() => a.emit.reset()).toThrow(IwpcDisposedError);
    other.emit.reset();
    await settle();
    expect(seen).toEqual(['b']);
    b.close();
    // A new bus() opens a new channel.
    const c = iwpc.bus(name, events);
    c.on.reset(() => seen.push('c'));
    other.emit.reset();
    await settle();
    expect(seen).toEqual(['b', 'c']);
  });
});
