import type { Page } from '@playwright/test';

import {
  call,
  childLab,
  expect,
  labParent,
  measure,
  openChild,
  peerStates,
  test
} from './lab';

/**
 * Volume and abuse: fan-out, rapid open/close, a reload loop under call
 * load, 1,000 concurrent calls, multi-MB and unusual payloads. Every call
 * either resolves or rejects with a documented error; none hangs.
 */

const DOCUMENTED = [
  'IwpcConnectionLostError',
  'IwpcTimeoutError',
  'IwpcAbortError',
  'IwpcDisposedError',
  'IwpcTransportError'
];

const modes = [
  { name: 'window', noopener: false },
  { name: 'noopener', noopener: true }
] as const;

/** Runs `n` concurrent echo calls inside the parent page, returns a summary. */
const burst = (page: Page, id: string, n: number, value: unknown) =>
  page.evaluate(
    async ([i, count, v]) => {
      const lab = (
        window as unknown as {
          lab: {
            peers: Map<
              string,
              { call: { echo(p: { v: unknown }): Promise<unknown> } }
            >;
          };
        }
      ).lab;
      const peer = lab.peers.get(i as string)!;
      const start = performance.now();
      const settled = await Promise.allSettled(
        Array.from({ length: count as number }, () => peer.call.echo({ v }))
      );
      return {
        ms: Math.round(performance.now() - start),
        ok: settled.filter((s) => s.status === 'fulfilled').length,
        errors: settled.flatMap((s) =>
          s.status === 'rejected' ? [(s.reason as Error).name] : []
        )
      };
    },
    [id, n, value] as const
  );

for (const mode of modes) {
  test.describe(mode.name, () => {
    test('1,000 concurrent calls all resolve', async ({ page }, info) => {
      await labParent(page);
      await openChild(page, 'c', mode);
      const r = await burst(page, 'c', 1_000, 'x');
      measure(info, `${mode.name}: 1,000 concurrent echo calls`, r);
      expect(r.ok).toBe(1_000);
    });

    test('fan-out to 12 children: every call reaches its own child', async ({
      page
    }, info) => {
      await labParent(page);
      const t0 = Date.now();
      const kids: Page[] = [];
      for (let i = 0; i < 12; i++)
        kids.push(await openChild(page, `k${i}`, mode));
      const opened = Date.now() - t0;
      const results = await Promise.all(
        kids.map((_, i) => call(page, `k${i}`, 'whoami'))
      );
      measure(info, `${mode.name}: 12 children opened in ms`, opened);
      expect(
        results.map((r) =>
          r.ok ? (r.value as { name: string }).name : r.error
        )
      ).toEqual(kids.map((_, i) => `k${i}`));
      // A burst to each at once.
      const bursts = await Promise.all(
        kids.map((_, i) => burst(page, `k${i}`, 100, i))
      );
      expect(bursts.every((b) => b.ok === 100)).toBe(true);
    });

    test('rapid open and close of 20 children: nothing hangs, no leftover peers', async ({
      page
    }, info) => {
      await labParent(page);
      const t0 = Date.now();
      const outcomes: string[] = [];
      for (let i = 0; i < 20; i++) {
        const kid = await openChild(page, `r${i}`, mode);
        const pending = call(
          page,
          `r${i}`,
          'sleep',
          { ms: 60_000 },
          { timeout: 5_000 }
        );
        // Close only once the call is in flight (the child's handler runs):
        // a call made after the parent saw the window close is made on a
        // closed peer and rejects with IwpcDisposedError, which is right
        // (#60) but not what this test measures.
        await expect
          .poll(() => childLab(kid, (lab) => lab.runs))
          .toBeGreaterThan(0);
        await kid.close();
        const r = await pending;
        outcomes.push(r.ok ? 'ok' : r.error);
      }
      measure(
        info,
        `${mode.name}: 20 open+close cycles in ms`,
        Date.now() - t0
      );
      expect(new Set(outcomes)).toEqual(new Set(['IwpcConnectionLostError']));
      // Every closed child's peer closes: a window reference is polled; a
      // `noopener` parent sees the child's Web Lock stay free for its
      // handshake timeout (4 s here) (#82, finding 8).
      await expect
        .poll(
          async () => {
            const last: string[] = [];
            for (let i = 0; i < 20; i++)
              last.push((await peerStates(page, `r${i}`)).at(-1)?.[1] ?? '');
            return [...new Set(last)];
          },
          { timeout: 15_000 }
        )
        .toEqual(['closed:windowClosed']);
      // The parent stays healthy.
      const kid = await openChild(page, 'last', mode);
      expect((await call(page, 'last', 'echo', { v: 1 })).ok).toBe(true);
      await kid.close();
    });

    test('child reload loop while the parent keeps calling: every call settles, the peer ends connected', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', { ...mode, timeout: 3_000 });
      // The parent calls every 15 ms until told to stop.
      await page.evaluate(() => {
        const lab = (
          window as unknown as {
            lab: {
              peers: Map<
                string,
                { call: { echo(p: { v: unknown }): Promise<unknown> } }
              >;
              loop: {
                running: boolean;
                settled: Array<string>;
                started: number;
              };
            };
          }
        ).lab;
        const peer = lab.peers.get('c')!;
        lab.loop = { running: true, settled: [], started: 0 };
        const tick = () => {
          if (!lab.loop.running) return;
          lab.loop.started += 1;
          peer.call.echo({ v: 1 }).then(
            () => lab.loop.settled.push('ok'),
            (e: Error) => lab.loop.settled.push(e.name)
          );
          setTimeout(tick, 15);
        };
        tick();
      });
      for (let i = 0; i < 30; i++) {
        await child.reload();
        await child.waitForSelector('body[data-state="connected"]', {
          state: 'attached'
        });
      }
      await page.evaluate(() => {
        (
          window as unknown as { lab: { loop: { running: boolean } } }
        ).lab.loop.running = false;
      });
      // Everything started has settled well within the 3 s call timeout.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const l = (
                window as unknown as {
                  lab: { loop: { settled: string[]; started: number } };
                }
              ).lab.loop;
              return l.settled.length === l.started;
            }),
          { timeout: 5_000 }
        )
        .toBe(true);
      const summary = await page.evaluate(() => {
        const l = (
          window as unknown as {
            lab: { loop: { settled: string[]; started: number } };
          }
        ).lab.loop;
        const counts: Record<string, number> = {};
        for (const s of l.settled) counts[s] = (counts[s] ?? 0) + 1;
        return { started: l.started, counts };
      });
      measure(
        info,
        `${mode.name}: 30 child reloads under a 15 ms call loop`,
        summary
      );
      for (const name of Object.keys(summary.counts)) {
        expect(['ok', ...DOCUMENTED]).toContain(name);
      }
      expect(summary.counts['ok'] ?? 0).toBeGreaterThan(0);
      await expect
        .poll(async () => (await peerStates(page, 'c')).at(-1)?.[1])
        .toBe('connected');
      expect((await call(page, 'c', 'echo', { v: 1 })).ok).toBe(true);
    });

    test('payloads: multi-MB, Map/Set/Date/typed arrays/BigInt round-trip; a function is refused and the connection survives', async ({
      page
    }, info) => {
      await labParent(page);
      await openChild(page, 'c', mode);

      const mb = await page.evaluate(async () => {
        const lab = (
          window as unknown as {
            lab: {
              peers: Map<
                string,
                { call: { echo(p: { v: unknown }): Promise<unknown> } }
              >;
            };
          }
        ).lab;
        const peer = lab.peers.get('c')!;
        const out: Record<string, unknown> = {};
        for (const size of [1, 8, 32]) {
          const bytes = new Uint8Array(size * 1024 * 1024);
          for (let i = 0; i < bytes.length; i += 4099) bytes[i] = i % 251;
          const start = performance.now();
          const back = (await peer.call.echo({ v: bytes })) as Uint8Array;
          let same = back.length === bytes.length;
          for (let i = 0; same && i < bytes.length; i += 4099)
            same = back[i] === bytes[i];
          out[`${size} MB`] = {
            ms: Math.round(performance.now() - start),
            same
          };
        }
        return out;
      });
      measure(info, `${mode.name}: Uint8Array round trips`, mb);
      for (const r of Object.values(mb))
        expect(r).toMatchObject({ same: true });

      const kinds = await page.evaluate(async () => {
        const lab = (
          window as unknown as {
            lab: {
              peers: Map<
                string,
                { call: { echo(p: { v: unknown }): Promise<unknown> } }
              >;
            };
          }
        ).lab;
        const peer = lab.peers.get('c')!;
        const date = new Date(Date.UTC(2020, 1, 29, 12, 34, 56, 789));
        const value = {
          map: new Map<unknown, unknown>([
            ['a', 1],
            [{ k: 1 }, new Set([1, 2])]
          ]),
          set: new Set(['x', 'y']),
          date,
          f64: new Float64Array([1.5, -2.5, NaN]),
          buf: new Uint16Array([1, 2, 3]).buffer,
          big: 12345678901234567890n,
          re: /a+b/gi,
          err: new RangeError('boom'),
          undef: undefined,
          neg0: -0,
          nested: { deep: [[[1]]] }
        };
        const back = (await peer.call.echo({ v: value })) as typeof value;
        return {
          map:
            back.map instanceof Map &&
            back.map.get('a') === 1 &&
            [...back.map.keys()][1] !== undefined,
          set: back.set instanceof Set && back.set.has('y'),
          date:
            back.date instanceof Date && back.date.getTime() === date.getTime(),
          f64:
            back.f64 instanceof Float64Array &&
            back.f64[1] === -2.5 &&
            Number.isNaN(back.f64[2]),
          buf:
            back.buf instanceof ArrayBuffer &&
            new Uint16Array(back.buf)[2] === 3,
          big: back.big === 12345678901234567890n,
          re: back.re instanceof RegExp && back.re.flags === 'gi',
          err: back.err instanceof RangeError && back.err.message === 'boom',
          undef: 'undef' in back && back.undef === undefined,
          neg0: Object.is(back.neg0, -0),
          nested: back.nested.deep[0]![0]![0] === 1
        };
      });
      measure(info, `${mode.name}: structured-clone kinds`, kinds);
      for (const [k, ok] of Object.entries(kinds)) expect(ok, k).toBe(true);

      // Non-cloneable params: IwpcTransportError, session stays up.
      const refused = await page.evaluate(async () => {
        const lab = (
          window as unknown as {
            lab: {
              peers: Map<
                string,
                {
                  state: string;
                  call: { echo(p: { v: unknown }): Promise<unknown> };
                }
              >;
            };
          }
        ).lab;
        const peer = lab.peers.get('c')!;
        const names: string[] = [];
        for (const v of [
          () => 1,
          { f() {} },
          Symbol('s'),
          document.body,
          new WeakMap()
        ]) {
          try {
            await peer.call.echo({ v });
            names.push('resolved');
          } catch (e) {
            names.push((e as Error).name);
          }
        }
        return { names, state: peer.state };
      });
      measure(info, `${mode.name}: non-cloneable params`, refused);
      expect(refused.names).toEqual(Array(5).fill('IwpcTransportError'));
      expect(refused.state).toBe('connected');
      expect((await call(page, 'c', 'echo', { v: 'still here' })).ok).toBe(
        true
      );
    });

    test('a handler result that cannot be cloned: the caller is told, not left hanging', async ({
      page
    }, info) => {
      await labParent(page);
      await openChild(page, 'c', { ...mode, timeout: 4_000 });
      const r = await call(page, 'c', 'bad');
      measure(info, `${mode.name}: handler returns a function`, r);
      expect(r.ok).toBe(false);
      expect((await call(page, 'c', 'echo', { v: 1 })).ok).toBe(true);
    });
  });
}
