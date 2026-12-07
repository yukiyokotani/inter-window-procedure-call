import { LANGS, localize, ROUTES } from '../src/site';
import { expect, test } from './fixtures';

/** Every route of the site in every language, as the build emits them. */
const PAGES = ROUTES.flatMap((route) =>
  LANGS.map((lang) => ({ route, lang, url: localize(route.path, lang) }))
);

for (const { route, lang, url } of PAGES) {
  test(`${url} loads directly without errors`, async ({ page }) => {
    const response = await page.goto(url);
    expect(response?.status()).toBe(200);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // The document says which language it is in and where the other one is.
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page).toHaveTitle(route.title[lang]);
    for (const other of LANGS) {
      await expect(
        page.locator(`link[rel="alternate"][hreflang="${other}"]`)
      ).toHaveAttribute('href', new RegExp(`${localize(route.path, other)}$`));
    }
  });
}

test('the routes that existed before the docs keep their URLs', async ({
  page
}) => {
  for (const demo of ['counter', 'dialog', 'fanout']) {
    for (const session of ['postmessage', 'broadcast']) {
      for (const url of [
        `/${demo}/${session}/`,
        `/${demo}/${session}/child/`
      ]) {
        const response = await page.goto(url);
        expect(response?.status(), url).toBe(200);
        await expect(page.locator('html')).toHaveAttribute('lang', 'en');
      }
    }
  }
});

test('an unknown URL is a 404, not a fallback page', async ({ request }) => {
  expect((await request.get('/ja/docs/nope/')).status()).toBe(404);
});
