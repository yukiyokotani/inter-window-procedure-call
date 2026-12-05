import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import type { ChildTest } from './pages/child';
import type { ParentTest } from './pages/parent';

/**
 * Red-team reproductions (issue #32) against the real handshakes, using the
 * fixture pages of `handshake.spec.ts` unchanged. Tests marked `test.fail`
 * reproduce an open issue (linked at each); the others are attacks that held
 * up and stay as regression tests.
 */

type ParentWindow = { t: ParentTest };
type ChildWindow = { t: ChildTest };

async function parentPage(page: Page, origin?: string): Promise<void> {
  await page.goto(
    origin === undefined ? '/parent.html' : `${origin}/parent.html`
  );
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

async function openChild(page: Page, noopener: boolean): Promise<Page> {
  const [popup, state] = await Promise.all([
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

async function navigateFromPage(target: Page, url: string): Promise<void> {
  await target.evaluate((href) => {
    location.href = href;
  }, url);
  await target.waitForURL(url);
}

const childLoad = (page: Page) =>
  page.evaluate(() => {
    const child = (window as unknown as ParentWindow).t.child;
    if (child === null) throw new Error('no child');
    return child.call.load({ timeout: 3_000 });
  });

/** A call from a child page to the parent, with a short timeout; resolves to the result or the error name. */
const childCallsParent = (child: Page) =>
  child.evaluate(async () => {
    const peer = await (window as unknown as ChildWindow).t.parent;
    return peer.call.add({ a: 1, b: 2 }, { timeout: 2_000 }).then(
      (sum) => `ok:${sum}`,
      (error: unknown) => (error instanceof Error ? error.name : String(error))
    );
  });

const parentOutcome = (child: Page) =>
  child.evaluate(() =>
    (window as unknown as ChildWindow).t.parent.then(
      () => 'connected',
      (error: unknown) => (error instanceof Error ? error.name : String(error))
    )
  );

test.describe('noopener mode', () => {
  // https://github.com/yukiyokotani/inter-window-procedure-call/issues/39
  // Fixed (#39): one live page per `noopener` connection. The duplicate's
  // `parent()` is refused (a Web Lock named after the connection), so it
  // never sends `$/connect` and the original keeps its session. Before,
  // each child took the other's `$/connect` result on the shared handshake
  // channel for "the parent moved" (R7) and reconnected, forever.
  test('a duplicated child tab does not break the connection of the original child', async ({
    page
  }) => {
    await parentPage(page);
    const original = await openChild(page, true);
    const originalLoad = await childLoad(page);

    // "Duplicate tab", or pasting the child's URL into a new tab: same
    // origin, same URL, so the same `__iwpc` connection id.
    const duplicate = await page.context().newPage();
    await duplicate.goto(original.url());
    expect(await parentOutcome(duplicate)).toBe('IwpcHandshakeError');

    for (let round = 0; round < 8; round += 1) {
      // The parent still talks to the window it opened ...
      expect(await childLoad(page).catch((e: Error) => e.message)).toBe(
        originalLoad
      );
      // ... and that window can still call the parent.
      expect(await childCallsParent(original)).toBe('ok:3');
      await page.waitForTimeout(250);
    }
  });

  test('once the original child tab is closed, a reloaded duplicate connects', async ({
    page
  }) => {
    await parentPage(page);
    const original = await openChild(page, true);
    const duplicate = await page.context().newPage();
    await duplicate.goto(original.url());
    expect(await parentOutcome(duplicate)).toBe('IwpcHandshakeError');

    await original.close();
    await duplicate.reload();
    expect(await parentOutcome(duplicate)).toBe('connected');
    expect(await childCallsParent(duplicate)).toBe('ok:3');
    expect(await childLoad(page)).toBe(
      await duplicate.evaluate(
        () => (window as unknown as ChildWindow).t.loadId
      )
    );
  });
});

test.describe('window mode: hostile or navigating windows', () => {
  test('a popup that navigates to another origin cannot reconnect, and the parent notices', async ({
    page
  }) => {
    await parentPage(page);
    const popup = await openChild(page, false);
    const parentOrigin = new URL(page.url()).origin;
    const other = new URL('/child.html', page.url());
    other.hostname = 'localhost';
    // The new page is an iwpc child that names the parent's origin: it does
    // everything right, from the wrong origin.
    other.searchParams.set('parentOrigin', parentOrigin);
    // Page-initiated, as a link or a redirect would (Playwright's goto() is
    // browser-initiated and severs the opener, which is not this scenario).
    await navigateFromPage(popup, other.href);
    await expect
      .poll(() =>
        page.evaluate(() => (window as unknown as ParentWindow).t.states)
      )
      .toEqual(['reconnecting']);
    // It never connects: the parent accepts only its allowed origin.
    await page.waitForTimeout(1_000);
    expect(
      await page.evaluate(() => (window as unknown as ParentWindow).t.states)
    ).toEqual(['reconnecting']);
    expect(await popup.locator('body[data-state]').count()).toBe(0);

    // Back to the allowed origin (an OAuth-style round trip): it reconnects.
    other.hostname = new URL(page.url()).hostname;
    other.search = '';
    await navigateFromPage(popup, other.href);
    await expect(popup.locator('body[data-state="connected"]')).toBeAttached();
    expect(await childLoad(page)).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('a cross-origin opener can neither connect to a child nor forge a $/connect result', async ({
    page
  }) => {
    // The attacker page is at http://localhost:PORT; the child at 127.0.0.1.
    const base = new URL(test.info().project.use.baseURL ?? '');
    const attacker = new URL(base.href);
    attacker.hostname = 'localhost';
    await parentPage(page, attacker.origin);
    const [child] = await Promise.all([
      page.context().waitForEvent('page'),
      page.evaluate((url) => {
        const w = window.open(url, '_blank', 'width=300,height=200');
        if (w === null) throw new Error('blocked');
        // Spray forged `$/connect` results (any id an attacker might guess),
        // each carrying a port the attacker keeps the other end of.
        const spray = setInterval(() => {
          for (let attempt = 1; attempt <= 3; attempt += 1) {
            const { port2 } = new MessageChannel();
            try {
              w.postMessage(
                {
                  jsonrpc: '2.0',
                  id: `guess:${attempt}`,
                  result: { version: 1, epoch: 'evil' }
                },
                '*',
                [port2]
              );
            } catch {
              // Not yet navigated.
            }
          }
        }, 50);
        setTimeout(() => clearInterval(spray), 6_000);
      }, new URL('/child.html', base).href)
    ]);
    await child.waitForFunction(() => 't' in window);
    // The child's handshake (4 s) times out: nothing it accepted.
    const outcome = await child.evaluate(() =>
      (window as unknown as ChildWindow).t.parent.then(
        () => 'connected',
        (error: unknown) => (error instanceof Error ? error.name : 'error')
      )
    );
    expect(outcome).toBe('IwpcHandshakeError');
  });
});
