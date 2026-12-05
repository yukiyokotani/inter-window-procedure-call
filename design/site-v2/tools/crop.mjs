// Element or region close-ups. Usage:
//   node tools/crop.mjs <out.png> <page> <selector> [lang] [theme] [width] [dsf] [motion]
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [out, page, selector, lang = 'en', theme = 'light', width = '1280', dsf = '2', motion = 'reduce'] = process.argv.slice(2);
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: Number(width), height: Number(process.env.H || 844) }, deviceScaleFactor: Number(dsf), colorScheme: theme, reducedMotion: motion === 'reduce' ? 'reduce' : 'no-preference' });
const p = await ctx.newPage();
p.on('console', (m) => m.type() === 'error' && console.log('console error', m.text()));
p.on('pageerror', (e) => console.log('page error', e.message));
await p.goto(pathToFileURL(path.join(root, `${page}.html`)).href + '#' + lang);
await p.evaluate(() => document.fonts.ready);
if (process.env.DO) await p.evaluate(process.env.DO);
await p.waitForTimeout(Number(process.env.WAIT || 600));
const el = p.locator(selector).first();
await el.scrollIntoViewIfNeeded();
await p.waitForTimeout(300);
if (process.env.VIEW) await p.screenshot({ path: out });
else await el.screenshot({ path: out });
await browser.close();
