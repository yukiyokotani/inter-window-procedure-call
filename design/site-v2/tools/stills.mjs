// Still exports: the social card (og.png) and the plates as PNG in stills/.
// Usage: node tools/stills.mjs   (PLAYWRIGHT=<path to playwright> if not resolvable)
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(path.join(root, 'stills'), { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const open = async (file, w, h, theme, dsf) => {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: dsf, colorScheme: theme, reducedMotion: 'reduce' });
  const p = await ctx.newPage();
  await p.goto(pathToFileURL(path.join(root, file)).href);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(700);
  return [ctx, p];
};
{
  const [ctx, p] = await open('tools/og.html', 1200, 630, 'light', 1);
  await p.screenshot({ path: path.join(root, 'og.png') });
  await ctx.close();
}
for (const theme of ['light', 'dark']) {
  const [ctx, p] = await open('index.html', 1600, 1000, theme, 2);
  await p.locator('#field').screenshot({ path: path.join(root, 'stills', `reachable-${theme}.png`) });
  await p.locator('.multiples').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  await p.locator('.multiples').screenshot({ path: path.join(root, 'stills', `configurations-${theme}.png`) });
  await p.locator('#wire-api').scrollIntoViewIfNeeded();
  await p.waitForTimeout(400);
  await p.locator('#wire-api').screenshot({ path: path.join(root, 'stills', `wire-${theme}.png`) });
  await ctx.close();
}
await browser.close();
