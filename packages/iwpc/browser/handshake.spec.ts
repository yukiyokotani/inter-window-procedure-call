import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';

import type { ChildTest } from './pages/child';
import type { ParentTest } from './pages/parent';

/**
 * Both handshakes and a call in each direction, child reload and child
 * close, in a real browser. The pages are `browser/pages/*`; each exposes a
 * small driver object as `window.t`.
 */

type ParentWindow = { t: ParentTest };
type ChildWindow = { t: ChildTest };

/** Fails a test on an uncaught exception in any page of its context. */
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

async function parentPage(page: Page): Promise<void> {
  await page.goto('/parent.html');
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

/** Opens the child popup and waits until both sides are connected. */
async function openChild(page: Page, noopener: boolean): Promise<Page> {
  const [popup, state] = await Promise.all([
    // The context's `page` event: Firefox emits no `popup` for `noopener`.
    page.context().waitForEvent('page'),
    page.evaluate(
      (n) => (window as unknown as ParentWindow).t.open({ noopener: n }),
      noopener
    )
  ]);
  expect(state).toBe('connected');
  await expect(popup.locator('body[data-state="connected"]')).toBeAttached();
  return popup;
}

const callChild = (page: Page, s: string) =>
  page.evaluate((text) => {
    const child = (window as unknown as ParentWindow).t.child;
    if (child === null) throw new Error('no child');
    return child.call.echo({ s: text });
  }, s);

const childLoad = (page: Page) =>
  page.evaluate(() => {
    const child = (window as unknown as ParentWindow).t.child;
    if (child === null) throw new Error('no child');
    return child.call.load();
  });

const callParent = (child: Page, a: number, b: number) =>
  child.evaluate(([x, y]) => (window as unknown as ChildWindow).t.add(x, y), [
    a,
    b
  ] as const);

const parentStates = (page: Page) =>
  page.evaluate(() => (window as unknown as ParentWindow).t.states);

for (const noopener of [false, true]) {
  const kind = noopener
    ? 'noopener popup (BroadcastChannel)'
    : 'popup (window handshake, MessagePort)';

  test.describe(kind, () => {
    test.beforeEach(async ({ page }) => parentPage(page));

    test('connects and calls in both directions; abort reaches the handler', async ({
      page
    }) => {
      const child = await openChild(page, noopener);
      expect(await callChild(page, 'to child')).toBe('to child');
      expect(await callParent(child, 2, 3)).toBe(5);
      const aborted = await page.evaluate(() =>
        (window as unknown as ParentWindow).t.abortHang()
      );
      expect(aborted).toBe('IwpcAbortError');
      await expect
        .poll(() =>
          child.evaluate(() => (window as unknown as ChildWindow).t.aborted)
        )
        .toBe(1);
    });

    test('child reload: the pending call is lost, the same peer reconnects', async ({
      page
    }) => {
      const child = await openChild(page, noopener);
      const firstLoad = await childLoad(page);
      await page.evaluate(() => (window as unknown as ParentWindow).t.hang());
      await child.reload();
      await expect(
        child.locator('body[data-state="connected"]')
      ).toBeAttached();
      expect(
        await page.evaluate(() => (window as unknown as ParentWindow).t.pending)
      ).toBe('IwpcConnectionLostError');
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as unknown as ParentWindow).t.child?.state
          )
        )
        .toBe('connected');
      expect(
        await page.evaluate(() =>
          (window as unknown as ParentWindow).t.sameAsFirst()
        )
      ).toBe(true);
      expect(await childLoad(page)).not.toBe(firstLoad);
      expect(await callChild(page, 'after reload')).toBe('after reload');
      expect(await callParent(child, 4, 4)).toBe(8);
      expect(await parentStates(page)).toEqual(['reconnecting', 'connected']);
    });

    test('child close: the pending call is lost and the parent does not hang', async ({
      page
    }) => {
      const child = await openChild(page, noopener);
      await page.evaluate(() => (window as unknown as ParentWindow).t.hang());
      await child.close();
      expect(
        await page.evaluate(() => (window as unknown as ParentWindow).t.pending)
      ).toBe('IwpcConnectionLostError');
      // With a window reference the parent closes for good; without one
      // ($/bye only) it waits for a reconnect that will not come.
      const expected = noopener
        ? ['reconnecting']
        : ['reconnecting', 'closed:windowClosed'];
      await expect.poll(() => parentStates(page)).toEqual(expected);
    });
  });
}

test.describe('popup on another site (#82 finding 11)', () => {
  // `127.0.0.1` and `localhost` are different sites. WebKit reports a
  // popup closed once it navigates to another site; one opened there from
  // the start must stay connected.
  test('connects, stays connected, survives a reload', async ({ page }) => {
    await parentPage(page);
    const childUrl = new URL('/child.html', page.url());
    childUrl.hostname = 'localhost';
    childUrl.searchParams.set('parentOrigin', new URL(page.url()).origin);
    const [popup, state] = await Promise.all([
      page.context().waitForEvent('page'),
      page.evaluate(
        ([url, origin]) =>
          (window as unknown as ParentWindow).t.open({
            noopener: false,
            url,
            origin
          }),
        [childUrl.href, childUrl.origin] as const
      )
    ]);
    expect(state).toBe('connected');
    await expect(popup.locator('body[data-state="connected"]')).toBeAttached();
    // Several of the parent's 250 ms `closed` polls.
    await page.waitForTimeout(1_500);
    expect(await callChild(page, 'still there')).toBe('still there');
    expect(await callParent(popup, 2, 3)).toBe(5);
    await popup.reload();
    await expect(popup.locator('body[data-state="connected"]')).toBeAttached();
    expect(await callChild(page, 'after reload')).toBe('after reload');
    expect(
      await page.evaluate(() => (window as unknown as ParentWindow).t.states)
    ).toEqual(['reconnecting', 'connected']);
  });
});

test.describe('iframe (attach)', () => {
  test.beforeEach(async ({ page }) => parentPage(page));

  test('same origin: connects, calls both ways, survives a reload, notices removal', async ({
    page
  }) => {
    const state = await page.evaluate(() =>
      (window as unknown as ParentWindow).t.attach('/child.html')
    );
    expect(state).toBe('connected');
    const frame = page.frames().find((f) => f.url().includes('/child.html'));
    if (frame === undefined) throw new Error('no frame');
    expect(await callChild(page, 'into the frame')).toBe('into the frame');
    expect(
      await frame.evaluate(() => (window as unknown as ChildWindow).t.add(1, 2))
    ).toBe(3);

    await page.evaluate(() =>
      (window as unknown as ParentWindow).t.reloadFrame()
    );
    await expect
      .poll(() => parentStates(page))
      .toEqual(['reconnecting', 'connected']);
    expect(await callChild(page, 'reloaded frame')).toBe('reloaded frame');

    await page.evaluate(() =>
      (window as unknown as ParentWindow).t.removeFrame()
    );
    await expect
      .poll(() => parentStates(page))
      .toEqual([
        'reconnecting',
        'connected',
        'reconnecting',
        'closed:windowClosed'
      ]);
  });

  test('cross origin: connects when both name the other origin', async ({
    page
  }) => {
    const parentOrigin = new URL(page.url()).origin;
    const childUrl = new URL('/child.html', page.url());
    childUrl.hostname = 'localhost';
    childUrl.searchParams.set('parentOrigin', parentOrigin);
    const state = await page.evaluate(
      ([src, origin]) =>
        (window as unknown as ParentWindow).t.attach(src, origin),
      [childUrl.href, childUrl.origin] as const
    );
    expect(state).toBe('connected');
    expect(await callChild(page, 'cross origin')).toBe('cross origin');
    const frame = page
      .frames()
      .find((f) => f.url().startsWith(childUrl.origin));
    if (frame === undefined) throw new Error('no frame');
    expect(
      await frame.evaluate(() => (window as unknown as ChildWindow).t.add(5, 6))
    ).toBe(11);
  });

  test('cross origin: the parent refuses a frame whose origin it did not allow', async ({
    page
  }) => {
    const childUrl = new URL('/child.html', page.url());
    childUrl.hostname = 'localhost';
    childUrl.searchParams.set('parentOrigin', new URL(page.url()).origin);
    // attach() expects this page's own origin by default.
    const state = await page.evaluate(
      (src) => (window as unknown as ParentWindow).t.attach(src),
      childUrl.href
    );
    expect(state).toBe('IwpcHandshakeError');
  });
});
