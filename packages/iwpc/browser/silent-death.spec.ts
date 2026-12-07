import type { Page } from '@playwright/test';

import {
  call,
  childCallsParent,
  childLab,
  expect,
  labParent,
  measure,
  openChild,
  peerStates,
  test
} from './lab';

/**
 * Peers that vanish without being asked to: every call ends with a
 * documented error and nothing hangs. Calls use a 6 s timeout, so a call
 * that ends by `IwpcTimeoutError` is the fallback the README promises, and
 * one that ends by `IwpcConnectionLostError` was noticed sooner.
 */

const HB = { interval: 500, timeout: 1_500 };
const OTHER = 'http://localhost:4180';
const CALL_TIMEOUT = 6_000;

const modes = [
  { name: 'window', open: { noopener: false } },
  { name: 'noopener', open: { noopener: true } }
] as const;

for (const mode of modes) {
  test.describe(mode.name, () => {
    test('child navigates to another site: the pending call is lost, the peer ends', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', mode.open);
      const pending = call(
        page,
        'c',
        'sleep',
        { ms: 60_000 },
        {
          timeout: CALL_TIMEOUT
        }
      );
      await child.goto(`${OTHER}/lab-parent.html`);
      const result = await pending;
      measure(info, `${mode.name}: child navigated to another origin`, {
        pending: result.ok ? 'ok' : result.error,
        afterMs: result.ms,
        states: await peerStates(page, 'c')
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(['IwpcConnectionLostError', 'IwpcTimeoutError']).toContain(
          result.error
        );
      }
      expect(result.ms).toBeLessThanOrEqual(CALL_TIMEOUT + 1_000);
      // Later calls never hang either.
      const later = await call(page, 'c', 'echo', { v: 1 }, { timeout: 2_000 });
      expect(later.ok).toBe(false);
      expect(later.ms).toBeLessThanOrEqual(3_000);
    });

    test('child closed: the pending call is lost at once', async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', mode.open);
      const pending = call(
        page,
        'c',
        'sleep',
        { ms: 60_000 },
        {
          timeout: CALL_TIMEOUT
        }
      );
      await child.close();
      const result = await pending;
      const states = await peerStates(page, 'c');
      measure(info, `${mode.name}: child closed`, {
        pending: result.ok ? 'ok' : result.error,
        afterMs: result.ms,
        states
      });
      expect(result).toMatchObject({
        ok: false,
        error: 'IwpcConnectionLostError'
      });
      expect(result.ms).toBeLessThan(2_000);
      if (mode.open.noopener) {
        // The goodbye puts the peer into `reconnecting`; with no window
        // reference nothing can tell "closed" from "reloading".
        expect(states.at(-1)?.[1]).toBe('reconnecting');
      } else {
        // The parent polls `window.closed` every 250 ms.
        await expect
          .poll(async () => (await peerStates(page, 'c')).at(-1)?.[1], {
            timeout: 1_000
          })
          .toBe('closed:windowClosed');
      }
    });

    test('opener closed while the child lives: the child’s pending call is lost', async ({
      page
    }, info) => {
      await labParent(page, { name: 'p' });
      // Detached: a bound child closes with its opener (the window tree,
      // #73), and this test is about a child that outlives it.
      const child = await openChild(page, 'c', {
        ...mode.open,
        lifetime: 'detached'
      });
      const pending = childCallsParent(
        child,
        'slow',
        { ms: 60_000 },
        CALL_TIMEOUT
      );
      await page.waitForTimeout(200);
      await page.close();
      const result = await pending;
      const states = await childLab(child, (lab) => lab.states);
      measure(info, `${mode.name}: opener closed`, {
        pending: result.ok ? 'ok' : result.error,
        afterMs: result.ms,
        childStates: states
      });
      expect(result.ok).toBe(false);
      expect(result.ms).toBeLessThanOrEqual(CALL_TIMEOUT + 1_000);
    });
  });
}

test.describe('Chromium: the child’s renderer crashes', () => {
  test.beforeEach(({ browserName }) => {
    test.skip(
      browserName !== 'chromium',
      'only Chromium can crash a renderer on demand (CDP Page.crash)'
    );
  });

  const crash = async (child: Page) => {
    const cdp = await child.context().newCDPSession(child);
    // The command never answers (the target is gone): do not await it.
    const crashed = new Promise<void>((resolve) => {
      child.on('crash', () => resolve());
    });
    cdp.send('Page.crash').catch(() => {});
    await crashed;
  };

  // Window mode is left out: Playwright's Chromium runs an opener and its
  // popup in one renderer (no site isolation), so the crash takes the
  // parent down too.
  for (const mode of modes.filter((m) => m.open.noopener)) {
    test(`${mode.name}: no heartbeat, the call ends by its own timeout`, async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', mode.open);
      const pending = call(
        page,
        'c',
        'sleep',
        { ms: 60_000 },
        {
          timeout: 3_000
        }
      );
      await crash(child);
      const result = await pending;
      measure(info, `${mode.name}: crash, no heartbeat`, {
        pending: result.ok ? 'ok' : result.error,
        afterMs: result.ms,
        states: await peerStates(page, 'c')
      });
      expect(result.ok).toBe(false);
      expect(result.ms).toBeLessThanOrEqual(4_000);
    });

    test(`${mode.name}: with a heartbeat the crash is noticed within its timeout`, async ({
      page
    }, info) => {
      await labParent(page);
      const child = await openChild(page, 'c', {
        ...mode.open,
        heartbeat: HB,
        timeout: 20_000
      });
      const pending = call(page, 'c', 'sleep', { ms: 60_000 });
      await crash(child);
      const result = await pending;
      measure(
        info,
        `${mode.name}: crash, heartbeat ${HB.interval}/${HB.timeout}`,
        {
          pending: result.ok ? 'ok' : result.error,
          afterMs: result.ms,
          states: await peerStates(page, 'c')
        }
      );
      // A crashed window never answers; in window mode the parent may also
      // see `closed`. Either way: well before the 20 s call timeout.
      expect(result).toMatchObject({
        ok: false,
        error: 'IwpcConnectionLostError'
      });
      expect(result.ms).toBeLessThan(HB.timeout + 1_500);
    });
  }
});
