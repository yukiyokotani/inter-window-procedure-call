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
