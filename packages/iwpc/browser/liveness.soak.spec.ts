import type { Page } from '@playwright/test';

import {
  call,
  expect,
  labParent,
  measure,
  openChild,
  peerStates,
  test,
  throttleTimers
} from './lab';

/**
 * Heartbeat and call liveness against peers that are slow, hung or have
 * throttled timers.
 *
 * `heartbeat` is off by default (there is no default to measure), so these
 * tests use what a UI that wants to notice a dead peer within seconds would
 * set: `interval: 1000, timeout: 3000`. Every number is printed as
 * `MEASURE [browser] …` and attached to the test as an annotation.
 *
 * What cannot be done under Playwright: it keeps every page visible and
 * focused (Chromium, Firefox, WebKit alike), so real background throttling
 * and `Page.setWebLifecycleState: frozen` (a no-op on a visible page) never
 * happen. Throttling is therefore emulated by `throttleTimers` (see lab.ts),
 * and "dead" is a main thread that spins.
 *
 * Window-mode children here live on a second origin (`localhost` vs
 * `127.0.0.1`), i.e. in another process; a same-origin child shares the
 * opener's main thread in all three engines, so hanging it hangs the parent
 * too, which says nothing about the library.
 */

const HB = { interval: 1_000, timeout: 3_000 };
const OTHER = 'http://localhost:4180';

type Mode = { name: string; open: { noopener: boolean; origin?: string } };
const MODES: Mode[] = [
  { name: 'window (cross-origin)', open: { noopener: false, origin: OTHER } },
  { name: 'noopener', open: { noopener: true } }
];

/** Blocks the page's main thread for `ms` (a hung tab). Resolves after. */
const hang = (page: Page, ms: number) =>
  page.evaluate((n) => {
    const end = Date.now() + n;
    while (Date.now() < end) {
      /* spin */
    }
  }, ms);

type Timeline = Array<[number, string]>;
const lastState = async (parent: Page, id: string) =>
  (await peerStates(parent, id)).at(-1)?.[1];
const labNow = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { lab: { now(): number } }).lab.now()
  );
const childStates = (child: Page) =>
  child.evaluate(
    () => (window as unknown as { lab: { states: Timeline } }).lab.states
  );

/** ms from `since` to the first state that is not connected. */
async function detection(parent: Page, id: string, since: number) {
  const lost = (await peerStates(parent, id)).find(
    ([at, s]) => at >= since && s !== 'connected'
  );
  return lost === undefined ? null : { ms: lost[0] - since, state: lost[1] };
}

for (const mode of MODES) {
  test.describe(`${mode.name}: a child whose thread hangs`, () => {
    test('heartbeat ends the session, the pending call rejects, the same peer recovers', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', {
        ...mode.open,
        heartbeat: HB,
        childHeartbeat: HB,
        timeout: 20_000
      });
      expect((await call(page, 'c', 'echo', { v: 1 })).ok).toBe(true);

      const since = await labNow(page);
      // Whether the parent shares the child's thread depends on the engine
      // and the platform (WebKit gives a noopener child its own on Linux,
      // not on macOS), so measure it: the longest gap between the parent's
      // own 50 ms ticks while the child hangs.
      await page.evaluate(() => {
        const w = window as unknown as { gap: number };
        let last = performance.now();
        w.gap = 0;
        setInterval(() => {
          const now = performance.now();
          w.gap = Math.max(w.gap, now - last);
          last = now;
        }, 50);
      });
      const pending = call(page, 'c', 'sleep', { ms: 8_000 });
      void hang(child, 7_000);
      const result = await pending;
      const lost = await detection(page, 'c', since);
      const gap = await page.evaluate(
        () => (window as unknown as { gap: number }).gap
      );
      const own = gap < 1_000;
      measure(info, `${mode.name}: child hung 7 s, hb 1000/3000`, {
        detectedAfterMs: lost?.ms,
        state: lost?.state,
        pendingCallRejectedAfterMs: result.ms,
        pendingCall: result.ok ? 'ok' : result.error,
        parentLongestTickGapMs: Math.round(gap)
      });
      if (own) {
        // Heartbeat timeout counts from the last answer, so detection is
        // bounded by `timeout` (+ scheduling slack), not by the 20 s call
        // timeout.
        const bound = HB.timeout + 1_500;
        expect(lost).not.toBeNull();
        expect(lost!.ms).toBeLessThan(bound);
        expect(result).toMatchObject({
          ok: false,
          error: 'IwpcConnectionLostError'
        });
        expect(result.ms).toBeLessThan(bound);
      } else {
        // The parent was blocked too: its timers fire late, back to back,
        // when the block ends, with the child's answers queued behind them.
        // That is no evidence against the child, and the session is kept
        // (#36); the call completes.
        expect(lost).toBeNull();
        expect(result).toMatchObject({ ok: true });
      }

      await expect
        .poll(() => lastState(page, 'c'), { timeout: 15_000 })
        .toBe('connected');
      expect((await call(page, 'c', 'echo', { v: 2 })).ok).toBe(true);
      measure(
        info,
        `${mode.name}: parent's states`,
        await peerStates(page, 'c')
      );
    });

    test('a stall shorter than the heartbeat timeout is not a death', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', {
        ...mode.open,
        heartbeat: HB,
        childHeartbeat: HB
      });
      await hang(child, 2_000);
      await page.waitForTimeout(4_000);
      const states = await peerStates(page, 'c');
      measure(info, `${mode.name}: 2 s stall`, states);
      expect(states.map(([, s]) => s)).toEqual(['connected']);
      expect((await call(page, 'c', 'echo', { v: 1 })).ok).toBe(true);
    });
  });

  test.describe(`${mode.name}: a parent whose thread hangs`, () => {
    test('a stall shorter than the child peer’s handshake timeout is survived', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', {
        ...mode.open,
        heartbeat: HB,
        childHeartbeat: HB,
        timeout: 20_000
      });
      // 6 s: the child's heartbeat gives up the session at 3 s and reconnects
      // for at most `handshakeTimeout` (4 s in the lab pages).
      void hang(page, 6_000);
      await page.waitForTimeout(6_500);
      await expect
        .poll(() => lastState(page, 'c'), { timeout: 15_000 })
        .toBe('connected');
      await expect
        .poll(() => call(page, 'c', 'echo', { v: 3 }))
        .toMatchObject({
          ok: true
        });
      measure(
        info,
        `${mode.name}: parent hung 6 s: child's states`,
        await childStates(child)
      );
    });
  });
}

test.describe('timers throttled in the page that runs the heartbeat (emulated)', () => {
  // Chromium throttles hidden pages' timers to one wake-up per second and,
  // after 5 minutes hidden, to one per minute ("intensive throttling");
  // Firefox and Safari do the same in spirit. `throttleTimers` emulates
  // that with a short period so the test is not five minutes long.

  test('one wake-up per second (background tab): a healthy peer stays connected', async ({
    page
  }, info) => {
    await throttleTimers(page, 1_000);
    await labParent(page);
    await openChild(page, 'c', {
      noopener: true,
      heartbeat: HB,
      childHeartbeat: HB
    });
    await page.waitForTimeout(8_000);
    const states = await peerStates(page, 'c');
    measure(info, 'timers 1 wake-up/s, hb 1000/3000, 8 s', states);
    expect(states.map(([, s]) => s)).toEqual(['connected']);
    expect((await call(page, 'c', 'echo', { v: 1 })).ok).toBe(true);
  });

  // #36, fixed: the timeout counts only once a ping went unanswered for
  // `timeout - interval`, so a tick and a timeout run back to back in one
  // wake-up no longer end a healthy session.
  test('a wake-up period above heartbeat.timeout (intensive throttling) keeps a healthy session, one-sided heartbeat', async ({
    page
  }, info) => {
    // 5 s wake-ups stand in for the 60 s of intensive throttling.
    await throttleTimers(page, 5_000);
    await labParent(page);
    await openChild(page, 'c', { noopener: true, heartbeat: HB });
    await page.waitForTimeout(16_000);
    const states = await peerStates(page, 'c');
    measure(
      info,
      'timers 1 wake-up/5 s, hb 1000/3000 on the parent, 16 s, healthy peer',
      states
    );
    expect(states.map(([, s]) => s)).toEqual(['connected']);
  });

  test('the same with a heartbeat on both sides', async ({ page }, info) => {
    await throttleTimers(page, 5_000);
    await labParent(page);
    const child = await openChild(page, 'c', {
      noopener: true,
      heartbeat: HB,
      childHeartbeat: HB
    });
    await page.waitForTimeout(16_000);
    const states = await peerStates(page, 'c');
    measure(
      info,
      'timers 1 wake-up/5 s, hb on both sides, 16 s, healthy peer: parent',
      states
    );
    measure(info, '… child', await childStates(child));
    expect(states.map(([, s]) => s)).toEqual(['connected']);
  });
});

test('heartbeat on the parent only: the pair recovers after the child hung', async ({
  page,
  browserName
}, info) => {
  // Chromium only: elsewhere a noopener child shares the parent's thread,
  // and a parent that was blocked as long as the child keeps the session
  // (#36).
  test.skip(browserName !== 'chromium', 'needs the child in its own process');
  // #35, fixed (R18): the parent's heartbeat timeout posts `$/bye` with
  // `suspended: true`, which the child reads once it runs again, and the two
  // reconnect.
  await labParent(page);
  const child = await openChild(page, 'c', {
    noopener: true,
    heartbeat: HB,
    timeout: 5_000
  });
  await hang(child, 6_000);
  await expect
    .poll(() => lastState(page, 'c'), { timeout: 10_000 })
    .toBe('connected');
  measure(
    info,
    'one-sided heartbeat, child hung 6 s: parent',
    await peerStates(page, 'c')
  );
  measure(info, '… child', await childStates(child));
  expect((await peerStates(page, 'c')).map(([, s]) => s)).toContain(
    'reconnecting'
  );
  await expect
    .poll(() => call(page, 'c', 'echo', { v: 4 }))
    .toMatchObject({ ok: true });
});

test('a parent unresponsive for heartbeat.timeout + handshakeTimeout: the child keeps reconnecting and recovers', async ({
  page,
  browserName
}, info) => {
  // #37, fixed (R19): a reconnecting child starts a new attempt on each
  // handshake timeout instead of closing.
  // Chromium only: elsewhere a noopener child shares the parent's thread,
  // so hanging the parent hangs the child's timers too.
  test.skip(browserName !== 'chromium', 'needs the child in its own process');
  await labParent(page);
  const child = await openChild(page, 'c', {
    noopener: true,
    heartbeat: HB,
    childHeartbeat: HB,
    timeout: 20_000
  });
  // Lab children use handshakeTimeout 4 s: they used to give up 3 s + 4 s
  // after the stall started.
  await hang(page, 9_000);
  await expect
    .poll(async () => (await childStates(child)).at(-1)?.[1], {
      timeout: 15_000
    })
    .toBe('connected');
  const states = await childStates(child);
  measure(info, 'parent hung 9 s: child states', states);
  expect(states.map(([, s]) => s)).not.toContain('closed:handshakeTimeout');
});
