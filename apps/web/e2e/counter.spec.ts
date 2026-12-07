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

    // 0.2 lost parent → child calls after a child reload over postMessage;
    // 0.3 reconnects the same peer on both session kinds.
    test('child reloaded while connected: parent → child works', async ({
      page
    }) => {
      const child = await reloadedChild(page);
      await expect(page.getByText('Connected', { exact: true })).toBeVisible();
      await page
        .getByRole('button', { name: 'Increment child remotely' })
        .click();
      await expect(count(child)).toHaveText('1');
    });

    test('a valid add returns the child count; an invalid one is rejected with the schema issue', async ({
      page
    }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: 'Open child' }).click()
      );
      await connected(child);
      await connected(page);
      const amount = page.getByLabel('Amount to add');
      const outcome = page.getByTestId('add-outcome');

      await amount.fill('5');
      await page.getByRole('button', { name: 'Add to child' }).click();
      await expect(outcome).toHaveText('child count is now 5');
      await expect(count(child)).toHaveText('5');

      for (const bad of ['-3', '0', '1.5']) {
        await amount.fill(bad);
        await page.getByRole('button', { name: 'Add to child' }).click();
        await expect(outcome).toContainText("Invalid params for 'add'");
        // The child's handler never ran.
        await expect(count(child)).toHaveText('5');
      }

      await amount.fill('2');
      await page.getByRole('button', { name: 'Add to child' }).click();
      await expect(outcome).toHaveText('child count is now 7');
      await expect(count(child)).toHaveText('7');
    });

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
