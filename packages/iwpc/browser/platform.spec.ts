import type { BrowserContext, Page } from '@playwright/test';

import { expect, measure, test } from './lab';

/**
 * Browser facts the window-tree design (#73) relies on, measured on plain
 * pages (`pages/facts.ts`, no iwpc). Each test asserts what was measured in
 * Chromium, Firefox and WebKit, so a browser that changes one of them fails
 * here before it breaks the design. Playwright closes and reloads pages the
 * way a user would (`runBeforeUnload: true` for a close), but cannot hide a
 * page, kill a renderer outside Chromium, or run on Android.
 */

type Facts = {
  log: [number, string][];
  ready: boolean;
  open(name: string, url: string, noopener: boolean): boolean;
  closeChildrenOnPagehide(): void;
  childClosed(name: string): boolean | null;
  postOnPagehide(channel: string): void;
  listen(channel: string): void;
  holdLock(name: string): Promise<boolean>;
  waitLock(name: string): void;
  openerClosed(): {
    opener: boolean | 'null';
    saved: boolean | 'null';
  };
  selfClose(): void;
  sharedWorker(): Promise<string>;
};

const OTHER = 'http://localhost:4180';

async function facts(page: Page, url = '/facts.html') {
  await page.goto(url);
  await ready(page);
}

async function ready(page: Page) {
  await page.waitForFunction(
    () => (window as unknown as { facts?: Facts }).facts?.ready === true
  );
}

const run = <T>(page: Page, fn: (f: Facts) => T) =>
  page.evaluate(
    (src) =>
      // eslint-disable-next-line @typescript-eslint/no-implied-eval
      new Function('f', `return (${src})(f)`)(
        (window as unknown as { facts: Facts }).facts
      ),
    fn.toString()
  ) as Promise<Awaited<T>>;

/** Opens a page from `opener` and returns the new page once it runs. */
async function openFrom(
  context: BrowserContext,
  opener: Page,
  name: string,
  noopener: boolean
) {
  const next = context.waitForEvent('page');
  await opener.evaluate(
    ([n, o]) =>
      (window as unknown as { facts: Facts }).facts.open(
        n as string,
        '/facts.html',
        o as boolean
      ),
    [name, noopener] as const
  );
  const page = await next;
  await ready(page);
  return page;
}

const closedWithin = (page: Page, ms: number) =>
  page.isClosed()
    ? Promise.resolve(true)
    : Promise.race([
        page.waitForEvent('close').then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(page.isClosed()), ms))
      ]);

const lockKey = () => `lk-${Math.random().toString(36).slice(2)}`;

/** Ms from `since` to the first log entry that starts with `prefix`, or null. */
async function firstLog(page: Page, prefix: string, since: number, ms: number) {
  const end = Date.now() + ms;
  for (;;) {
    const hit = (
      await page.evaluate(
        () => (window as unknown as { facts: Facts }).facts.log
      )
    ).find(([, w]) => w.startsWith(prefix));
    if (hit) return { ms: hit[0] - since, what: hit[1] };
    if (Date.now() > end) return null;
    await new Promise((r) => setTimeout(r, 50));
  }
}

test.describe('a window closes itself', () => {
  for (const noopener of [false, true]) {
    test(`opened by script, ${noopener ? 'noopener' : 'with opener'}`, async ({
      page,
      context
    }, info) => {
      await facts(page);
      const child = await openFrom(context, page, 'c', noopener);
      if (noopener)
        expect(await run(child, (f) => f.openerClosed())).toEqual({
          opener: 'null',
          saved: 'null'
        });
      // Firefox closes the page before evaluate returns.
      await run(child, (f) => f.selfClose()).catch(() => {});
      const closed = await closedWithin(child, 2_000);
      measure(info, `self close (${noopener ? 'noopener' : 'opener'})`, closed);
      expect(closed).toBe(true);
    });
  }
});

test.describe("an opener closes its children from 'pagehide'", () => {
  const ends = [
    {
      name: 'the opener is closed',
      end: (p: Page) => p.close({ runBeforeUnload: true })
    },
    { name: 'the opener reloads', end: (p: Page) => p.reload() },
    {
      name: 'the opener navigates to another origin',
      end: (p: Page) => p.goto(`${OTHER}/facts.html`)
    }
  ];
  for (const { name, end } of ends) {
    test(name, async ({ page, context }, info) => {
      await facts(page);
      const child = await openFrom(context, page, 'c', false);
      await run(page, (f) => f.closeChildrenOnPagehide());
      await end(page);
      const closed = await closedWithin(child, 2_000);
      measure(info, `ref.close() in pagehide: ${name}`, closed);
      expect(closed).toBe(true);
    });
  }
});

test.describe("a BroadcastChannel message posted in 'pagehide'", () => {
  const ends = [
    {
      name: 'the poster is closed',
      end: (p: Page) => p.close({ runBeforeUnload: true })
    },
    { name: 'the poster reloads', end: (p: Page) => p.reload() },
    {
      name: 'the poster navigates to another origin',
      end: (p: Page) => p.goto(`${OTHER}/facts.html`)
    }
  ];
  for (const { name, end } of ends) {
    test(name, async ({ page, context, browserName }, info) => {
      await facts(page);
      const listener = await context.newPage();
      await facts(listener);
      const channel = lockKey();
      await listener.evaluate(
        (c) => (window as unknown as { facts: Facts }).facts.listen(c),
        channel
      );
      await page.evaluate(
        (c) => (window as unknown as { facts: Facts }).facts.postOnPagehide(c),
        channel
      );
      const since = Date.now();
      await end(page);
      const got = await firstLog(listener, 'bc:', since, 2_000);
      measure(info, `BroadcastChannel post in pagehide: ${name}`, got);
      // WebKit lost it in 4 of 25 closes and 2 of 25 navigations away (0 of
      // 25 reloads): a goodbye from 'pagehide' is best effort there, and the
      // design must not depend on it. Chromium and Firefox lost none.
      if (browserName !== 'webkit') expect(got).not.toBeNull();
    });
  }
});

test.describe('a Web Lock held by a page', () => {
  const ends = [
    {
      name: 'the holder is closed',
      end: (p: Page) => p.close({ runBeforeUnload: true })
    },
    { name: 'the holder reloads', end: (p: Page) => p.reload() },
    {
      name: 'the holder navigates within the origin',
      end: (p: Page) => p.goto('/facts.html?next')
    }
  ];
  for (const { name, end } of ends) {
    test(`is released when ${name}`, async ({ page, context }, info) => {
      await facts(page);
      const waiter = await context.newPage();
      await facts(waiter);
      const key = lockKey();
      await page.evaluate(
        (k) => (window as unknown as { facts: Facts }).facts.holdLock(k),
        key
      );
      await waiter.evaluate(
        (k) => (window as unknown as { facts: Facts }).facts.waitLock(k),
        key
      );
      expect(await firstLog(waiter, 'lock:', Date.now(), 300)).toBeNull();
      const since = Date.now();
      await end(page);
      const got = await firstLog(waiter, 'lock:', since, 3_000);
      measure(info, `Web Lock release: ${name}`, got);
      expect(got).not.toBeNull();
    });
  }

  test('is released when the renderer crashes (Chromium only)', async ({
    page,
    context,
    browserName
  }, info) => {
    test.skip(
      browserName !== 'chromium',
      'only Chromium lets a test crash a page'
    );
    await facts(page);
    const waiter = await context.newPage();
    // A crash takes the renderer process down; the waiter must live in
    // another one, so it is on the other origin (site isolation).
    await facts(waiter, `${OTHER}/facts.html`);
    const holder = await context.newPage();
    await facts(holder);
    // Locks are per origin: the waiter for the holder's lock is `page`
    // (same origin as the holder). Chromium may share the renderer between
    // same-site pages, so check the waiter survives.
    const key = lockKey();
    await holder.evaluate(
      (k) => (window as unknown as { facts: Facts }).facts.holdLock(k),
      key
    );
    await page.evaluate(
      (k) => (window as unknown as { facts: Facts }).facts.waitLock(k),
      key
    );
    const cdp = await context.newCDPSession(holder);
    const since = Date.now();
    void cdp.send('Page.crash').catch(() => {});
    await holder.waitForEvent('crash', { timeout: 5_000 }).catch(() => {});
    const alive = await page
      .evaluate(() => 1)
      .then(() => true)
      .catch(() => false);
    const got = alive ? await firstLog(page, 'lock:', since, 3_000) : null;
    measure(info, 'Web Lock release: the holder crashes', {
      waiterSurvived: alive,
      got
    });
    expect(alive).toBe(true);
    expect(got).not.toBeNull();
  });
});

test.describe("a child reads 'opener.closed'", () => {
  test('after the opener reloads, navigates away, then closes', async ({
    page,
    context,
    browserName
  }, info) => {
    await facts(page);
    const child = await openFrom(context, page, 'c', false);
    expect(await run(child, (f) => f.openerClosed())).toEqual({
      opener: false,
      saved: false
    });
    await page.reload();
    await ready(page);
    const afterReload = await run(child, (f) => f.openerClosed());
    await page.goto(`${OTHER}/facts.html`);
    const afterNavigation = await run(child, (f) => f.openerClosed());
    await page.close({ runBeforeUnload: true });
    // Firefox can report the opener gone a moment after the page is closed.
    await expect
      .poll(() => run(child, (f) => f.openerClosed()), { timeout: 2_000 })
      .toEqual({ opener: 'null', saved: true });
    const afterClose = await run(child, (f) => f.openerClosed());
    measure(info, 'opener.closed', {
      afterReload,
      afterNavigation,
      afterClose
    });
    expect(afterReload).toEqual({ opener: false, saved: false });
    // WebKit severs the opener when it navigates to another site: the
    // child's `opener` turns null and a saved reference reads closed, as if
    // the opener had closed. Chromium and Firefox keep it.
    expect(afterNavigation).toEqual(
      browserName === 'webkit'
        ? { opener: 'null', saved: true }
        : { opener: false, saved: false }
    );
    expect(afterClose).toEqual({ opener: 'null', saved: true });
  });
});

test("an opener reads its child's 'closed' after the child reloads, navigates away, then closes", async ({
  page,
  context,
  browserName
}, info) => {
  await facts(page);
  const child = await openFrom(context, page, 'c', false);
  const closed = () => run(page, (f) => f.childClosed('c'));
  await child.reload();
  await ready(child);
  const afterReload = await closed();
  await child.goto(`${OTHER}/facts.html`);
  const afterNavigation = await closed();
  await child.close({ runBeforeUnload: true });
  // Firefox can report `closed` a moment after the page is gone.
  const t0 = Date.now();
  await expect.poll(closed, { timeout: 2_000 }).toBe(true);
  const afterClose = { closed: true, afterMs: Date.now() - t0 };
  measure(info, "child's closed", { afterReload, afterNavigation, afterClose });
  expect(afterReload).toBe(false);
  // WebKit again: the reference reads closed once the child is on another
  // site, so the opener can no longer close it or watch it.
  expect(afterNavigation).toBe(browserName === 'webkit');
});

test('a child that leaves for another origin and comes back: WebKit has cut its opener for good (#82 finding 11)', async ({
  page,
  context,
  browserName
}, info) => {
  await facts(page);
  const child = await openFrom(context, page, 'c', false);
  await child.goto(`${OTHER}/facts.html`);
  await ready(child);
  const away = await run(child, (f) => f.openerClosed());
  await child.goto('/facts.html');
  await ready(child);
  const back = await run(child, (f) => f.openerClosed());
  const closed = await run(page, (f) => f.childClosed('c'));
  measure(info, 'opener after a round trip', { away, back, closed });
  // WebKit: the parent's reference reads closed and the child, even back on
  // the parent's origin, has no opener: no window handshake can reach the
  // parent again, so `watchClosed` ending the peer loses nothing. Chromium
  // cuts the child's opener too but keeps the reference open; Firefox
  // keeps both.
  expect({ opener: back.opener, closed }).toEqual(
    {
      webkit: { opener: 'null', closed: true },
      chromium: { opener: 'null', closed: false },
      firefox: { opener: false, closed: false }
    }[browserName]
  );
});

test('SharedWorker', async ({ page, context }, info) => {
  await facts(page);
  const other = await context.newPage();
  await facts(other);
  const first = await run(page, (f) => f.sharedWorker());
  const second = await run(other, (f) => f.sharedWorker());
  measure(info, 'SharedWorker', { first, second });
  expect(second).toBe(JSON.stringify({ ports: 2 }));
});
