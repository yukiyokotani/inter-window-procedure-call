import { expect, test as base, type Page } from '@playwright/test';

/**
 * Fails every test on an uncaught exception or a console `error` in ANY page
 * of the context, popups included.
 */
export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const watch = (page: Page) => {
        page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
        page.on('console', (m) => {
          if (m.type() === 'error') errors.push(`console.error: ${m.text()}`);
        });
      };
      context.pages().forEach(watch);
      context.on('page', watch);
      await use(errors);
      expect(errors, 'uncaught errors / console errors').toEqual([]);
    },
    { auto: true }
  ]
});

export { expect };

export const TRANSPORTS = ['postmessage', 'broadcast'] as const;
export type Transport = (typeof TRANSPORTS)[number];

/**
 * Clicks `click` on `page` and returns the popup it opens. Waits on the
 * context's `page` event rather than the page's `popup` event: the
 * BroadcastChannel transport opens children with `noopener`, for which Firefox
 * (Playwright) never emits `popup`.
 */
export async function openPopup(page: Page, click: () => Promise<void>) {
  const [popup] = await Promise.all([
    page.context().waitForEvent('page'),
    click()
  ]);
  await popup.waitForLoadState('domcontentloaded');
  return popup;
}

export const connected = (page: Page) =>
  expect(page.getByText('Connected', { exact: true })).toBeVisible();

export const count = (page: Page) => page.getByTestId('count');
