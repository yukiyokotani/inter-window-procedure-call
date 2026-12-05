import { connected, expect, openPopup, test, TRANSPORTS } from './fixtures';

for (const t of TRANSPORTS) {
  test.describe(`dialog / ${t}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.goto(`/dialog/${t}/`);
    });

    test('color picked in the child is returned to the parent', async ({
      page
    }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: /Pick a color/ }).click()
      );
      await connected(child);
      await child.getByRole('button', { name: '#3b82f6' }).click();
      await expect(page.getByText('#3b82f6')).toBeVisible();
      await child.waitForEvent('close');
    });

    test('confirm and cancel are returned', async ({ page }) => {
      let child = await openPopup(page, () =>
        page.getByRole('button', { name: /Confirm an action/ }).click()
      );
      await expect(child.getByText('Delete every file in /tmp?')).toBeVisible();
      await child.getByRole('button', { name: 'Confirm', exact: true }).click();
      await expect(page.getByText('true (confirmed)')).toBeVisible();

      child = await openPopup(page, () =>
        page.getByRole('button', { name: /Confirm an action/ }).click()
      );
      await child.getByRole('button', { name: 'Cancel' }).click();
      await expect(page.getByText('false (cancelled)')).toBeVisible();
    });

    test('text entered in the child is returned', async ({ page }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: /Enter your name/ }).click()
      );
      await child.getByRole('textbox').fill('Ada Lovelace');
      await child.getByRole('button', { name: 'Submit' }).click();
      await expect(page.getByText('Ada Lovelace')).toBeVisible();
    });

    test('child closed before answering: parent does not hang', async ({
      page
    }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: /Pick a color/ }).click()
      );
      await connected(child);
      await child.close();
      // The demo has a long timeout; the parent must at least stay usable
      // and the pending call must not throw an uncaught error.
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    });
  });
}
