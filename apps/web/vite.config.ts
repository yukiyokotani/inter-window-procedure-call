import { globSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));

/**
 * Multi-page app: every `index.html` below `apps/web` is one route, served at
 * its directory URL (`/counter/postmessage/`). Each route is a real file on
 * static hosting, so popups opened with `window.open` load directly by URL.
 */
const pages = Object.fromEntries(
  globSync('**/index.html', {
    cwd: root,
    exclude: (name) => name === 'node_modules' || name === 'dist'
  }).map((file) => [
    dirname(file) === '.' ? 'index' : dirname(file),
    join(root, file)
  ])
);

/**
 * `import snippet from './x.txt?highlight'` (optionally `&lang=ts`) yields
 * `{ code, html }` with the HTML produced by shiki at build time, so shiki and
 * its grammars never reach the browser.
 */
function highlight(): Plugin {
  const query = /\?highlight(?:&lang=(\w+))?$/;
  return {
    name: 'iwpc:highlight',
    enforce: 'pre',
    async load(id) {
      const match = query.exec(id);
      if (!match) return null;
      const file = id.slice(0, match.index);
      this.addWatchFile(file);
      const code = (await readFile(file, 'utf8')).trimEnd();
      const { codeToHtml } = await import('shiki');
      const html = await codeToHtml(code, {
        lang: match[1] ?? 'tsx',
        theme: 'github-dark-default'
      });
      return `export default ${JSON.stringify({ code, html })};`;
    }
  };
}

export default defineConfig({
  // The custom domain serves the site from the root.
  base: '/',
  // Unknown URLs are real 404s, as on GitHub Pages (no SPA fallback).
  appType: 'mpa',
  plugins: [highlight(), react(), tailwindcss()],
  resolve: {
    alias: { '@': resolve(root, 'src') }
  },
  build: {
    rollupOptions: { input: pages }
  }
});
