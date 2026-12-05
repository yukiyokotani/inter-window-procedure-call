import { expect, test } from './fixtures';

const ROUTES = [
  '/',
  ...['counter', 'dialog', 'fanout'].flatMap((demo) =>
    ['postmessage', 'broadcast'].flatMap((t) => [
      `/${demo}/${t}/`,
      `/${demo}/${t}/child/`
    ])
  )
];

for (const route of ROUTES) {
  test(`${route} loads directly without errors`, async ({ page }) => {
    const response = await page.goto(route);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
}
