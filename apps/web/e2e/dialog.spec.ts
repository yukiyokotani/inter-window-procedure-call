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
      // Polled: the popup may already be gone, and a 'close' event once missed never comes again.
      await expect.poll(() => child.isClosed()).toBe(true);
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

    test('aborting the call rejects it in the parent and cancels the handler in the child', async ({
      page
    }) => {
      const child = await openPopup(page, () =>
        page.getByRole('button', { name: /Confirm an action/ }).click()
      );
      await expect(child.getByText('Delete every file in /tmp?')).toBeVisible();
      await expect(
        child.getByRole('button', { name: 'Confirm', exact: true })
      ).toBeEnabled();

      await page.getByRole('button', { name: 'Abort the call' }).click();

      await expect(page.getByText('the call was aborted')).toBeVisible();
      // The remote handler's signal fired: the dialog is taken down.
      await expect(
        child.getByText('The parent cancelled this request')
      ).toBeVisible();
      await expect(
        child.getByRole('button', { name: 'Confirm', exact: true })
      ).toBeDisabled();
      // The parent is usable again.
      await expect(
        page.getByRole('button', { name: /Confirm an action/ })
      ).toBeEnabled();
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
