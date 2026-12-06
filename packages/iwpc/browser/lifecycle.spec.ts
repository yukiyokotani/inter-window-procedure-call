import { expect, test as base } from '@playwright/test';
import type { Page, TestInfo } from '@playwright/test';

import type { LifecycleChild } from './pages/lc-child';
import type { LifecycleParent } from './pages/lc-parent';

/**
 * The back/forward cache (R13) and sandboxed frames (R14) in real
 * browsers. Pages: `browser/pages/lc-*`.
 *
 * Whether a browser keeps a page in the back/forward cache is its decision
 * (Chromium, for instance, does not cache a page that shares its browsing
 * context group with an opener or popup). Each bfcache test therefore checks
 * the outcome either way, and records which one happened as a `bfcache`
 * annotation: `restored` (the same page came back, `pageshow` with
 * `persisted`, and iwpc reconnected it) or `reloaded` (the browser loaded
 * the page anew, which iwpc treats as a reload).
 */

type ParentWindow = { t: LifecycleParent };
type ChildWindow = { t: LifecycleChild };

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const watch = (page: Page) => {
        page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
      };
      context.pages().forEach(watch);
      context.on('page', watch);
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true }
  ]
});

// Playwright turns the back/forward cache off by default; this file wants
// each browser's own behaviour. Chromium caches pages only in its full build
// (the default headless shell reports `BackForwardCacheDisabledForDelegate`)
// and without `--disable-back-forward-cache`. Firefox and WebKit, as
// Playwright drives them, never restored a page in our runs (not even a
// page without iwpc), so there the tests check the reload path. Options
// meant for another browser are ignored.
test.use({
  channel: [
    async ({ browserName }, use) =>
      use(browserName === 'chromium' ? 'chromium' : undefined),
    { scope: 'worker' }
  ],
  launchOptions: {
    ignoreDefaultArgs: ['--disable-back-forward-cache'],
    firefoxUserPrefs: {
      'browser.sessionhistory.max_total_viewers': 8,
      'fission.bfcacheInParent': true
    }
  }
});

/**
 * Runs `f` on the parent page's driver. `f` is sent as source, so it may
 * use nothing but its argument.
 */
const parentT = <T>(
  page: Page,
  f: (t: LifecycleParent) => T | Promise<T>
): Promise<T> => page.evaluate(`(${f.toString()})(window.t)`) as Promise<T>;

async function parentPage(page: Page): Promise<void> {
  await page.goto('/lc-parent.html');
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

function record(info: TestInfo, outcome: 'restored' | 'reloaded'): void {
  info.annotations.push({
    type: 'bfcache',
    description: `${info.project.name}: ${outcome}`
  });
}

/** Navigates `page` away and back; whether the same page came back. */
async function awayAndBack(page: Page): Promise<boolean> {
  const before = await page.evaluate(
    () => (window as unknown as { t: { loadId: string } }).t.loadId
  );
  await page.goto('/lc-away.html');
  await expect(page.locator('body[data-ready]')).toBeAttached();
  // A restore from the cache fires no `load`.
  await page.goBack({ waitUntil: 'commit' });
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as unknown as { t?: { loadId: string } }).t?.loadId ?? null
      )
    )
    .not.toBeNull();
  const after = await page.evaluate(
    () => (window as unknown as { t: { loadId: string } }).t.loadId
  );
  return before === after;
}

test.describe('back/forward cache', () => {
  test.beforeEach(async ({ page }) => parentPage(page));

  test('a parent page with a frame: both come back and reconnect', async ({
    page
  }, info) => {
    expect(await parentT(page, (t) => t.attach('/lc-child.html'))).toBe(
      'connected'
    );
    const restored = await awayAndBack(page);
    record(info, restored ? 'restored' : 'reloaded');
    // Chromium caches it: the suspend/resume path must have run.
    if (info.project.name === 'chromium') expect(restored).toBe(true);
    if (restored) {
      expect(await parentT(page, (t) => t.shows)).toEqual([false, true]);
      // Both pages were suspended (their sessions ended) and resumed: the
      // child starts a new attempt and the same peer connects again.
      await expect
        .poll(() => parentT(page, (t) => t.states))
        .toEqual(['reconnecting', 'connected']);
    } else {
      expect(await parentT(page, (t) => t.attach('/lc-child.html'))).toBe(
        'connected'
      );
    }
    expect(await parentT(page, (t) => t.echo('after'))).toBe('after');
  });

  for (const noopener of [false, true]) {
    test(`a popup child (${noopener ? 'noopener' : 'with opener'}) navigates away and back`, async ({
      page
    }, info) => {
      const [popup, state] = await Promise.all([
        // The context's `page` event: Firefox emits no `popup` for `noopener`.
        page.context().waitForEvent('page'),
        page.evaluate(
          (n) => (window as unknown as ParentWindow).t.open({ noopener: n }),
          noopener
        )
      ]);
      expect(state).toBe('connected');
      await expect
        .poll(() => parentT(page, (t) => t.child?.state ?? null))
        .toBe('connected');
      await parentT(page, (t) => t.hang());

      const restored = await awayAndBack(popup);
      record(info, restored ? 'restored' : 'reloaded');
      // Chromium caches a popup without an opener relationship (a popup
      // with one shares its browsing context group, which it never caches).
      if (info.project.name === 'chromium') expect(restored).toBe(noopener);
      // Either way the parent's call in flight ended with the session.
      expect(await parentT(page, (t) => t.pending)).toBe(
        'IwpcConnectionLostError'
      );
      await expect
        .poll(() => parentT(page, (t) => t.states))
        .toEqual(['reconnecting', 'connected']);
      if (restored) {
        const child = await popup.evaluate(
          () => (window as unknown as ChildWindow).t
        );
        expect(child.shows).toEqual([false, true]);
        expect(child.states).toEqual([
          'connected',
          'reconnecting',
          'connected'
        ]);
      }
      expect(await parentT(page, (t) => t.echo('back'))).toBe('back');
      expect(
        await popup.evaluate(() =>
          (window as unknown as ChildWindow).t.add(2, 3)
        )
      ).toBe(5);
    });
  }
});

test.describe('sandboxed frame (opaque origin)', () => {
  test.beforeEach(async ({ page }) => parentPage(page));

  const childSrc = (page: Page) => {
    const url = new URL('/lc-child.html', page.url());
    url.searchParams.set('parentOrigin', new URL(page.url()).origin);
    return url.href;
  };

  test('connects with sandboxed: true and calls both ways', async ({
    page
  }) => {
    const src = childSrc(page);
    expect(
      await page.evaluate(
        (s) =>
          (window as unknown as ParentWindow).t.attach(s, {
            frame: 'sandbox',
            sandboxed: true
          }),
        src
      )
    ).toBe('connected');
    expect(await parentT(page, (t) => t.echo('opaque'))).toBe('opaque');
    const frame = page.frames().find((f) => f.url().includes('lc-child'));
    if (frame === undefined) throw new Error('no frame');
    expect(await frame.evaluate(() => window.origin)).toBe('null');
    expect(
      await frame.evaluate(() => (window as unknown as ChildWindow).t.add(4, 5))
    ).toBe(9);
  });

  test('without the opt-in the parent ignores it', async ({ page }) => {
    expect(
      await page.evaluate(
        (s) =>
          (window as unknown as ParentWindow).t.attach(s, { frame: 'sandbox' }),
        childSrc(page)
      )
    ).toBe('IwpcHandshakeError');
  });

  test('a sandboxed child that does not name the parent origin is told why', async ({
    page
  }) => {
    // Started, not awaited: the handshake times out on the parent's side.
    await page.evaluate(() => {
      void (window as unknown as ParentWindow).t.attach('/lc-child.html', {
        frame: 'sandbox',
        sandboxed: true
      });
    });
    await expect
      .poll(async () => {
        const frame = page.frames().find((f) => f.url().includes('lc-child'));
        return frame === undefined
          ? null
          : frame.evaluate(
              () =>
                (window as unknown as { t?: ChildWindow['t'] }).t?.error ?? null
            );
      })
      .toBe('TypeError');
  });

  test('pinned: the page the frame navigates to next is not served', async ({
    page
  }) => {
    const src = childSrc(page);
    expect(
      await page.evaluate(
        (s) =>
          (window as unknown as ParentWindow).t.attach(s, {
            frame: 'sandbox',
            sandboxed: true
          }),
        src
      )
    ).toBe('connected');
    const frame = page.frames().find((f) => f.url().includes('lc-child'));
    if (frame === undefined) throw new Error('no frame');
    // The frame's content navigates itself (to another copy of the page,
    // which would happily connect).
    await frame.evaluate((s) => {
      location.href = `${s}&second`;
    }, src);
    // The first page's final $/bye closes the pinned parent.
    await expect
      .poll(() => parentT(page, (t) => t.states))
      .toEqual(['closed:bye']);
    const second = page.frames().find((f) => f.url().includes('second'));
    if (second === undefined) throw new Error('no second page');
    await expect
      .poll(
        () =>
          second.evaluate(
            () =>
              (window as unknown as { t?: ChildWindow['t'] }).t?.error ?? null
          ),
        { timeout: 10_000 }
      )
      .toBe('IwpcHandshakeError');
  });
});
