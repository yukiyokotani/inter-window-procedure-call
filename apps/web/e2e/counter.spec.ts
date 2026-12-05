import type { Page } from '@playwright/test';
import {
  connected,
  count,
  expect,
  openPopup,
  test,
  TRANSPORTS
} from './fixtures';

for (const t of TRANSPORTS) {
  test.describe(`counter / ${t}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(`/counter/${t}/`);
    });

    test('calls flow parent → child and child → parent', async ({ page }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: 'Open child' }).click()
      );
      await connected(child);
      await connected(page);

      await page
        .getByRole('button', { name: 'Increment child remotely' })
        .click();
      await expect(count(child)).toHaveText('1');
      await expect(count(page)).toHaveText('0');

      await child
        .getByRole('button', { name: 'Increment parent remotely' })
        .click();
      await child
        .getByRole('button', { name: 'Increment parent remotely' })
        .click();
      await expect(count(page)).toHaveText('2');
      await expect(count(child)).toHaveText('1');
    });

    const reloadedChild = async (page: Page) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: 'Open child' }).click()
      );
      await connected(child);
      await child.reload();
      await connected(child);
      return child;
    };

    test('child reloaded while connected: child → parent works', async ({
      page
    }) => {
      const child = await reloadedChild(page);
      await child
        .getByRole('button', { name: 'Increment parent remotely' })
        .click();
      await expect(count(page)).toHaveText('1');
    });

    // Observed on the 0.x demo: after the child reloads, the parent's call to
    // the child over postMessage times out (BroadcastChannel recovers). The
    // v1 port must make this pass on both transports.
    const title = 'child reloaded while connected: parent → child works';
    const body = async ({ page }: { page: Page }) => {
      const child = await reloadedChild(page);
      await page
        .getByRole('button', { name: 'Increment child remotely' })
        .click();
      await expect(count(child)).toHaveText('1');
    };
    if (t === 'postmessage') test.fixme(title, body);
    else test(title, body);

    test('child closed: parent neither hangs nor throws', async ({ page }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: 'Open child' }).click()
      );
      await connected(child);
      await child.close();
      // Whatever the demo shows, the parent stays interactive.
      await page.getByRole('button', { name: 'Local +' }).click();
      await expect(count(page)).toHaveText('1');
      const incr = page.getByRole('button', {
        name: 'Increment child remotely'
      });
      if (await incr.isEnabled()) await incr.click();
      await page.getByRole('button', { name: 'Local +' }).click();
      await expect(count(page)).toHaveText('2');
    });
  });
}

for (const t of TRANSPORTS) {
  test(`counter / ${t}: popup blocked leaves the parent usable`, async ({
    page,
    errors
  }) => {
    // A popup blocker makes window.open() return null.
    await page.addInitScript(() => {
      window.open = () => null;
    });
    await page.goto(`/counter/${t}/`);
    await page.getByRole('button', { name: 'Open child' }).click();

    await expect(
      page.getByRole('button', { name: 'Increment child remotely' })
    ).toBeDisabled();
    await page.getByRole('button', { name: 'Local +' }).click();
    await expect(count(page)).toHaveText('1');

    // postMessage: open() rejects and the demo logs it with console.error.
    // BroadcastChannel opens with `noopener`, where window.open() returns null
    // even on success, so a blocked popup is only noticed when the handshake
    // times out later (after this test has finished): nothing is logged yet.
    expect(errors).toHaveLength(t === 'postmessage' ? 1 : 0);
    errors.length = 0;
  });
}
