import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';

import { connected, expect, openPopup, test, TRANSPORTS } from './fixtures';

/**
 * Accessibility (axe, WCAG 2.x A/AA + best practices) of every route, and no
 * horizontal page scroll at phone width. The demo is the library's public face.
 */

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
  test(`${route}: no axe violations`, async ({ page }) => {
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const { violations } = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
      .analyze();
    expect(
      violations.map((v) => ({
        id: v.id,
        impact: v.impact,
        nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5)
      }))
    ).toEqual([]);
  });

  test(`${route}: no horizontal page scroll at 390 px`, async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(route);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth
    );
    expect(overflow).toBeLessThanOrEqual(0);
  });
}

/** The interesting states are the connected ones: both windows, axe each. */
async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'])
    .analyze();
  return violations.map((v) => ({
    id: v.id,
    nodes: v.nodes.map((n) => n.target.join(' ')).slice(0, 5)
  }));
}

for (const t of TRANSPORTS) {
  test(`counter / ${t}: connected parent and child have no axe violations`, async ({
    page
  }) => {
    await page.goto(`/counter/${t}/`);
    const child = await openPopup(page, () =>
      page.getByRole('button', { name: 'Open child' }).click()
    );
    await connected(child);
    await connected(page);
    await page.getByRole('button', { name: 'Add to child' }).click();
    expect(await axe(page)).toEqual([]);
    expect(await axe(child)).toEqual([]);
  });

  test(`dialog / ${t}: an open dialog has no axe violations`, async ({
    page
  }) => {
    await page.goto(`/dialog/${t}/`);
    const child = await openPopup(page, () =>
      page.getByRole('button', { name: /Confirm an action/ }).click()
    );
    await expect(child.getByText('Delete every file in /tmp?')).toBeVisible();
    expect(await axe(page)).toEqual([]);
    expect(await axe(child)).toEqual([]);
  });

  test(`fanout / ${t}: parent with children has no axe violations`, async ({
    page
  }) => {
    await page.goto(`/fanout/${t}/`);
    const child = await openPopup(page, () =>
      page.getByRole('button', { name: 'Open another child' }).click()
    );
    await connected(child);
    expect(await axe(page)).toEqual([]);
    expect(await axe(child)).toEqual([]);
  });
}
