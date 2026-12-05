import { DOCS, docPath, LANGS, localize } from '../src/site';
import { connected, count, expect, openPopup, test } from './fixtures';

const SWITCH = { en: '日本語', ja: 'English' } as const;

test.describe('language switch', () => {
  for (const path of [
    '/',
    '/docs/',
    '/docs/verification/',
    '/counter/postmessage/'
  ]) {
    test(`${path}: to Japanese and back`, async ({ page }) => {
      await page.goto(path);
      await page.getByRole('link', { name: SWITCH.en }).click();
      await expect(page).toHaveURL(new RegExp(`/ja${path}$`));
      await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

      await page.getByRole('link', { name: SWITCH.ja }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page).not.toHaveURL(/\/ja\//);
      await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    });
  }

  test('links stay in the language of the page', async ({ page }) => {
    await page.goto('/ja/');
    await page
      .getByRole('navigation', { name: 'サイト' })
      .getByRole('link', { name: 'ドキュメント' })
      .click();
    await expect(page).toHaveURL(/\/ja\/docs\/$/);
    await page.getByRole('link', { name: /次へ/ }).click();
    await expect(page).toHaveURL(/\/ja\/docs\/contracts\/$/);
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
  });
});

for (const lang of LANGS) {
  test.describe(`docs (${lang})`, () => {
    test('the sidebar lists every page and marks the current one', async ({
      page
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.goto(localize('/docs/errors/', lang));
      const sidebar = page.locator('aside');
      for (const doc of DOCS) {
        await expect(
          sidebar.getByRole('link', { name: doc.title[lang], exact: true })
        ).toHaveAttribute('href', localize(docPath(doc.slug), lang));
      }
      await expect(sidebar.locator('[aria-current="page"]')).toHaveText(
        DOCS.find((doc) => doc.slug === 'errors')?.title[lang] ?? ''
      );
    });

    test('previous and next walk through every page in order', async ({
      page
    }) => {
      await page.goto(localize('/docs/', lang));
      const pager = page.getByRole('navigation', {
        name: lang === 'ja' ? '前後のページ' : 'Previous and next page'
      });
      await expect(pager.getByRole('link')).toHaveCount(1);
      for (const doc of DOCS.slice(1)) {
        await pager.getByRole('link').last().click();
        await expect(page).toHaveURL(
          new RegExp(`${localize(docPath(doc.slug), lang)}$`)
        );
        await expect(page.getByRole('heading', { level: 1 })).toHaveText(
          doc.title[lang]
        );
      }
      // The last page has only a previous link.
      await expect(pager.getByRole('link')).toHaveCount(1);
    });

    test('below the sidebar breakpoint the page list is a disclosure', async ({
      page
    }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(localize('/docs/bus/', lang));
      await expect(page.locator('aside')).toBeHidden();
      const list = page.locator('details');
      const target = DOCS.find((doc) => doc.slug === 'testing');
      await expect(
        list.getByRole('link', { name: target?.title[lang], exact: true })
      ).toBeHidden();
      await list.locator('summary').click();
      await list
        .getByRole('link', { name: target?.title[lang], exact: true })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`${localize('/docs/testing/', lang)}$`)
      );
    });

    test('code samples are highlighted and can be copied', async ({
      page,
      context,
      browserName
    }) => {
      test.skip(
        browserName !== 'chromium',
        'clipboard permissions are a Chromium feature in Playwright'
      );
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      await page.goto(localize('/docs/', lang));
      const block = page.locator('figure').filter({ hasText: 'contract.ts' });
      await expect(block.locator('pre.shiki')).toBeVisible();
      await block.getByRole('button', { name: 'Copy' }).click();
      expect(
        await page.evaluate(() => navigator.clipboard.readText())
      ).toContain('export const childApi = defineContract({');
    });

    test('the verification page shows the model as the spec has it', async ({
      page
    }) => {
      await page.goto(localize('/docs/verification/', lang));
      // Names that must come from packages/iwpc/spec, whatever the language.
      for (const name of [
        'SettleOnce',
        'EventualSettle',
        'HandshakeConverges'
      ]) {
        await expect(page.locator(`#${name}`)).toBeVisible();
      }
      await expect(
        page.getByRole('cell', { name: 'Iwpc.cfg', exact: true })
      ).toBeVisible();
      await expect(
        page.getByRole('cell', { name: 'mutants/SettleOnce.cfg' })
      ).toBeVisible();
      await expect(page.locator('#not-proven')).toBeVisible();
      // In-page link from a mutant to the property it must violate.
      await page
        .getByRole('row', { name: /mutants\/RunOnce\.cfg/ })
        .getByRole('link', { name: 'RunOnce' })
        .click();
      await expect(page).toHaveURL(/#RunOnce$/);
      await expect(page.locator('#RunOnce')).toBeInViewport();
    });
  });
}

test('the landing page links to the verification page', async ({ page }) => {
  await page.goto('/');
  await page
    .locator('#verification')
    .getByRole('link', { name: /Properties, state counts and limits/ })
    .click();
  await expect(page).toHaveURL(/\/docs\/verification\/$/);
});

for (const lang of LANGS) {
  test(`${lang}: the landing page explains the concept and shows no code sample`, async ({
    page
  }) => {
    await page.goto(localize('/', lang));
    await expect(page.locator('#concept')).toBeVisible();
    await expect(page.locator('#verification')).toBeVisible();
    await expect(page.locator('#demos').getByRole('link')).toHaveCount(7);
    await expect(page.locator('figure, pre')).toHaveCount(0);
    await page
      .getByRole('link', {
        name: lang === 'ja' ? 'はじめに' : 'Getting started'
      })
      .click();
    await expect(page).toHaveURL(new RegExp(`${localize('/docs/', lang)}$`));
  });
}

test('the Japanese counter demo connects and calls', async ({ page }) => {
  await page.goto('/ja/counter/postmessage/');
  const child = await openPopup(page, () =>
    page.getByRole('button', { name: '子を開く' }).click()
  );
  // The popup is opened by a relative URL, so it is the Japanese child page.
  await expect(child).toHaveURL(/\/ja\/counter\/postmessage\/child\/$/);
  await expect(child.locator('html')).toHaveAttribute('lang', 'ja');
  await expect(child.getByText('接続済み', { exact: true })).toBeVisible();
  await expect(page.getByText('接続済み', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '子のカウンターを増やす' }).click();
  await expect(count(child)).toHaveText('1');
  await child.getByRole('button', { name: '親のカウンターを増やす' }).click();
  await expect(count(page)).toHaveText('1');
});

test('the English demo still opens the English child', async ({ page }) => {
  await page.goto('/counter/broadcast/');
  const child = await openPopup(page, () =>
    page.getByRole('button', { name: 'Open child' }).click()
  );
  await connected(child);
  await expect(child.locator('html')).toHaveAttribute('lang', 'en');
});
