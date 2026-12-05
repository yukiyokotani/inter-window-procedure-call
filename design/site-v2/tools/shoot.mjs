// Screenshots for review. Usage: node tools/shoot.mjs <out-dir> [name-filter]
// Run from design/site-v2 with the repo's Playwright: see README.
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'shots'));
const filter = process.argv[3] || '';
mkdirSync(out, { recursive: true });
const url = (page) => pathToFileURL(path.join(root, page)).href;

const jobs = [];
for (const page of ['index', 'docs', 'demo'])
  for (const [vw, w, h] of [['desktop', 1280, 800], ['mobile', 390, 844]])
    for (const lang of ['en', 'ja'])
      for (const theme of ['light', 'dark'])
        jobs.push({ name: `${page}-${vw}-${lang}-${theme}`, page, w, h, lang, theme, scale: vw === 'mobile' ? 2 : 1 });

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
for (const j of jobs) {
  if (filter && !j.name.includes(filter)) continue;
  const open = async (scale) => {
    const ctx = await browser.newContext({ viewport: { width: j.w, height: j.h }, deviceScaleFactor: scale, colorScheme: j.theme, reducedMotion: 'reduce' });
    const p = await ctx.newPage();
    p.on('console', (m) => { if (m.type() === 'error') console.log('console error', j.name, m.text()); });
    p.on('pageerror', (e) => console.log('page error', j.name, e.message));
    await p.goto(url(`${j.page}.html`) + '#' + j.lang);
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(500);
    return [ctx, p];
  };
  // The software GL used here cannot capture more than about 8000 device
  // pixels at once: tall pages are taken in parts (tools/stitch.py joins them).
  const scale = Number(process.env.DSF || j.scale);
  const [ctx, p] = await open(scale);
  const file = (suffix) => path.join(out, `${j.name}${suffix}.png`);
  const height = await p.evaluate(() => document.documentElement.scrollHeight);
  if (process.env.FOLD) {
    await p.screenshot({ path: file('') });
  } else if (height * scale <= 8000) {
    await p.screenshot({ path: file(''), fullPage: true });
  } else {
    await p.addStyleTag({ content: '.nav { position: relative !important; }' });
    const part = Math.floor(7800 / scale);
    await p.setViewportSize({ width: j.w, height: part });
    await p.waitForTimeout(300);
    const total = await p.evaluate(() => document.documentElement.scrollHeight);
    for (let y = 0, i = 0; y < total; y += part, i++) {
      const h = Math.min(part, total - y);
      if (h < part) await p.setViewportSize({ width: j.w, height: h });
      await p.evaluate((top) => window.scrollTo(0, top), y);
      await p.waitForTimeout(350);
      await p.screenshot({ path: file(`.part${String(i).padStart(2, '0')}`) });
    }
  }
  await ctx.close();
  console.log(j.name);
}
await browser.close();
