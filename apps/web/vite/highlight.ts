import { readFile } from 'node:fs/promises';

import type { Plugin } from 'vite';

const THEME = 'github-dark-default';

/** Highlights `code` at build time, so shiki never reaches the browser. */
export async function highlightCode(code: string, lang: string) {
  const { codeToHtml } = await import('shiki');
  return { code, html: await codeToHtml(code, { lang, theme: THEME }) };
}

/**
 * `import snippet from './x.ts?highlight'` (optionally `&lang=ts`) yields
 * `{ code, html }` with the HTML produced by shiki at build time.
 */
export function highlight(): Plugin {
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
      const highlighted = await highlightCode(code, match[1] ?? 'tsx');
      return `export default ${JSON.stringify(highlighted)};`;
    }
  };
}
