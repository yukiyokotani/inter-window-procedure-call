import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import type { TreePage } from './pages/tree';

/**
 * The window tree across a hung page (E4): a session that drops while both
 * pages live is not a page end. Real waits for the heartbeat timeout, so
 * it runs with the soak suite (`pnpm e2e:soak`).
 *
 * Chromium only: there a `noopener` child runs in its own process.
 * Elsewhere (and for a popup with an opener, even cross-origin, in this
 * setup) the child shares the parent's main thread, the parent is blocked
 * as long as the child, and the session is kept (#36): there is no drop to
 * test.
 */

const on = <T>(
  page: Page,
  f: (t: TreePage, arg: string) => T | Promise<T>,
  arg?: string
): Promise<T> =>
  page.evaluate(
    `(${f.toString()})(window.t, ${JSON.stringify(arg ?? null)})`
  ) as Promise<T>;

/** Blocks the page's main thread for `ms` (a hung tab). Resolves after. */
const hang = (page: Page, ms: number) =>
  page.evaluate((n) => {
    const end = Date.now() + n;
    while (Date.now() < end) {
      /* spin */
    }
  }, ms);

const HB = { interval: 1_000, timeout: 3_000 };

test('a child hung beyond the heartbeat: both sides recover, the child stays bound and listed, a close request issued meanwhile resolves', async ({
  context,
  page,
  browserName
}) => {
  test.skip(browserName !== 'chromium', 'needs the child in its own process');
  test.setTimeout(60_000);
  await page.goto('/tree.html');
  await expect(page.locator('body[data-ready]')).toBeAttached();
  const [child, id] = await Promise.all([
    context.waitForEvent('page'),
    page.evaluate(
      ([u, hb]) =>
        (window as unknown as { t: TreePage }).t.open(u, {
          noopener: true,
          heartbeat: hb
        }),
      ['/tree.html?parent=1&refuse=1&heartbeat=1', HB] as const
    )
  ]);
  await expect(child.locator('body[data-ready]')).toBeAttached();
  expect(await on(child, (t) => t.parent)).toBe('connected');

  // Hang the child for longer than the heartbeat timeout, shorter than the
  // give-up time (the adopt timeout, 10 s by default).
  const hung = hang(child, 7_000);
  // The parent notices the session down, then asks for the close while it
  // is: the request waits for the session to come back.
  await expect
    .poll(() => on(page, (t, i) => t.peerStates(i).at(-1), id), {
      timeout: 6_000
    })
    .not.toBe('connected');
  const asked = on(page, (t, i) => t.closeChild(i), id);
  await hung;

  // The child refuses (its guard says no; the request's time also ran out
  // during the hang): the request resolves, and nothing closes.
  expect(await asked).toMatchObject({ closed: false, reason: 'refused' });
  await expect
    .poll(() => on(page, (t, i) => t.peerStates(i).at(-1), id), {
      timeout: 15_000
    })
    .toBe('connected');
  expect(child.isClosed()).toBe(false);
  expect(await on(page, (t) => t.children())).toEqual([id]);
  expect(await on(page, (t, i) => t.lifetimeOf(i), id)).toBe('bound');
  expect(await on(page, (t, i) => t.ping(i), id)).toBe(id);
  expect(await on(child, (t) => t.path())).toEqual([
    await on(page, (t) => t.windowId),
    id
  ]);

  // Still bound: the parent's end closes it.
  await page.close();
  await expect.poll(() => child.isClosed(), { timeout: 10_000 }).toBe(true);
});
