import { afterEach, describe, expect, it } from 'vitest';

import { IwpcTransportError, type Transport } from './transport';

export interface ContractSubject {
  /** Two connected ends. */
  create(): readonly [Transport, Transport];
  /** Whether closing one end closes the other. */
  peerCloseSignals: boolean;
  supportsTransfer: boolean;
}

const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 20));

export function runTransportContract(
  name: string,
  subject: ContractSubject
): void {
  describe(`Transport contract: ${name}`, () => {
    const open: Transport[] = [];
    const pair = (): readonly [Transport, Transport] => {
      const ends = subject.create();
      open.push(...ends);
      return ends;
    };
    afterEach(() => {
      for (const t of open.splice(0)) t.close();
    });

    it('delivers structured-clone values both ways', async () => {
      const [a, b] = pair();
      const atB: unknown[] = [];
      const atA: unknown[] = [];
      b.onMessage((d) => atB.push(d));
      a.onMessage((d) => atA.push(d));
      a.send({ m: new Map([[1, new Date(0)]]), n: 1 });
      b.send('back');
      await tick();
      expect(atB).toEqual([{ m: new Map([[1, new Date(0)]]), n: 1 }]);
      expect(atA).toEqual(['back']);
    });

    it('keeps order', async () => {
      const [a, b] = pair();
      const got: unknown[] = [];
      b.onMessage((d) => got.push(d));
      for (let i = 0; i < 20; i++) a.send(i);
      await tick();
      expect(got).toEqual(Array.from({ length: 20 }, (_, i) => i));
    });

    it('supports multiple listeners and idempotent unsubscribe', async () => {
      const [a, b] = pair();
      const one: unknown[] = [];
      const two: unknown[] = [];
      const off = b.onMessage((d) => one.push(d));
      b.onMessage((d) => two.push(d));
      a.send(1);
      await tick();
      off();
      off();
      a.send(2);
      await tick();
      expect(one).toEqual([1]);
      expect(two).toEqual([1, 2]);
    });

    it('isolates a throwing listener', async () => {
      const [a, b] = pair();
      const got: unknown[] = [];
      b.onMessage(() => {
        throw new Error('boom');
      });
      b.onMessage((d) => got.push(d));
      a.send(1);
      a.send(2);
      await tick();
      expect(got).toEqual([1, 2]);
      expect(b.closed).toBe(false);
    });

    it('rejects non-cloneable payloads with IwpcTransportError and stays usable', async () => {
      const [a, b] = pair();
      const got: unknown[] = [];
      b.onMessage((d) => got.push(d));
      let thrown: unknown;
      try {
        a.send({ f: () => 1 });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(IwpcTransportError);
      expect((thrown as IwpcTransportError).cause).toBeInstanceOf(Error);
      expect(a.closed).toBe(false);
      a.send('ok');
      await tick();
      expect(got).toEqual(['ok']);
    });

    it('close(): flips closed synchronously, is idempotent, fires onClose once', async () => {
      const [a] = pair();
      let calls = 0;
      a.onClose(() => calls++);
      expect(a.closed).toBe(false);
      a.close();
      expect(a.closed).toBe(true);
      a.close();
      await tick();
      expect(calls).toBe(1);
    });

    it('send after close throws IwpcTransportError', () => {
      const [a] = pair();
      a.close();
      expect(() => a.send(1)).toThrow(IwpcTransportError);
    });

    it('delivers nothing after close() returns', async () => {
      const [a, b] = pair();
      const got: unknown[] = [];
      a.onMessage((d) => got.push(d));
      b.send(1);
      await tick();
      b.send(2);
      a.close();
      await tick();
      expect(got).toEqual([1]);
    });

    it('onClose listener added after close fires asynchronously, once; unsubscribe cancels it', async () => {
      const [a] = pair();
      a.close();
      let calls = 0;
      a.onClose(() => calls++);
      expect(calls).toBe(0);
      const cancelled = a.onClose(() => (calls += 100));
      cancelled();
      cancelled();
      await tick();
      expect(calls).toBe(1);
    });

    it('isolates a throwing onClose listener', async () => {
      const [a] = pair();
      let calls = 0;
      a.onClose(() => {
        throw new Error('boom');
      });
      a.onClose(() => calls++);
      a.close();
      await tick();
      expect(calls).toBe(1);
    });

    if (subject.peerCloseSignals) {
      it('closing one end closes the other', async () => {
        const [a, b] = pair();
        let calls = 0;
        b.onClose(() => calls++);
        a.close();
        await tick();
        expect(b.closed).toBe(true);
        expect(calls).toBe(1);
      });
    }

    if (!subject.supportsTransfer) {
      it('rejects a non-empty transfer list', () => {
        const [a] = pair();
        expect(() => a.send(1, [new ArrayBuffer(1)])).toThrow(
          IwpcTransportError
        );
        a.send(1, []);
      });
    }
  });
}
