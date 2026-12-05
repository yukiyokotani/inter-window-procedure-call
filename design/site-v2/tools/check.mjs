// axe (WCAG 2 A/AA + best practices), horizontal overflow and console errors,
// for every page x language x theme x width. Usage: node tools/check.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT || 'playwright');
const axe = readFileSync(process.env.AXE || require.resolve('axe-core/axe.min.js'), 'utf8');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let bad = 0, runs = 0;
for (const page of ['index', 'docs', 'demo'])
  for (const w of [390, 1280])
    for (const lang of ['en', 'ja'])
      for (const theme of ['light', 'dark']) {
        const ctx = await browser.newContext({ viewport: { width: w, height: 844 }, colorScheme: theme, reducedMotion: 'reduce' });
        const p = await ctx.newPage();
        const errors = [];
        p.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
        p.on('pageerror', (e) => errors.push(e.message));
        await p.goto(pathToFileURL(path.join(root, `${page}.html`)).href + '#' + lang);
        await p.evaluate(() => document.fonts.ready);
        await p.waitForTimeout(300);
        const pageErrors = errors.slice(); // axe's own stylesheet preload is refused on file://
        await p.addScriptTag({ content: axe });
        const res = await p.evaluate(() => window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'], preload: false }));
        const overflow = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        const small = await p.evaluate(() => [...document.querySelectorAll('a, button')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.height < 24 || r.width < 24); }).map((e) => e.textContent.trim().slice(0, 20) + ' ' + Math.round(e.getBoundingClientRect().width) + 'x' + Math.round(e.getBoundingClientRect().height)));
        runs++;
        const name = `${page} ${w} ${lang} ${theme}`;
        if (res.violations.length || overflow > 0 || pageErrors.length || small.length) {
          bad++;
          console.log(name, { overflow, errors: pageErrors, small });
          for (const v of res.violations) console.log('  ', v.id, v.nodes.length, v.nodes.slice(0, 3).map((n) => n.target.join(' ') + ' :: ' + (n.any[0]?.message || n.failureSummary || '').slice(0, 140)));
        }
        await ctx.close();
      }
await browser.close();
console.log(`${runs} runs, ${bad} with findings`);
