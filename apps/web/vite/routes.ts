import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Plugin } from 'vite';

import { LANGS, localize, ROUTES, type Lang, type Route } from '../src/site';

const escape = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

function html(route: Route, lang: Lang, origin: string): string {
  const url = (l: Lang) => `${origin}${localize(route.path, l)}`;
  const alternates = [
    ...LANGS.map((l) => [l, url(l)] as const),
    ['x-default', url('en')] as const
  ]
    .map(
      ([hreflang, href]) =>
        `    <link rel="alternate" hreflang="${hreflang}" href="${href}" />`
    )
    .join('\n');
  return `<!doctype html>
<html lang="${lang}" class="dark">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
    <link rel="alternate icon" href="/favicon.ico" sizes="16x16 32x32 48x48 64x64" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <title>${escape(route.title[lang])}</title>
    <meta name="description" content="${escape(route.description[lang])}" />
    <link rel="canonical" href="${url(lang)}" />
${alternates}
  </head>
  <body class="min-h-screen bg-background font-sans">
    <div id="root"></div>
    <script type="module" src="/src/pages/${route.entry}"></script>
  </body>
</html>
`;
}

/**
 * Multi-page app without HTML files in the tree: every route of `src/site.ts`
 * becomes one HTML document per language (`/docs/errors/index.html`,
 * `/ja/docs/errors/index.html`), each a real file on static hosting, so popups
 * opened with `window.open` load directly by URL. A page reads its language
 * from `<html lang>`; both languages of a route share one page module.
 */
export function routes(root: string): Plugin {
  // The canonical origin is the custom domain GitHub Pages serves.
  const origin = `https://${readFileSync(join(root, 'public/CNAME'), 'utf8').trim()}`;
  // `public/icon.svg` is the one source of the icon; the favicon carries the
  // same path with colours for light and dark browser chrome.
  const path = (file: string) =>
    / d="([^"]+)"/.exec(readFileSync(join(root, 'public', file), 'utf8'))?.[1];
  if (
    path('icon.svg') === undefined ||
    path('icon.svg') !== path('favicon.svg')
  ) {
    throw new Error(
      'iwpc:routes: public/favicon.svg must have the path of public/icon.svg'
    );
  }
  const documents = new Map<string, string>();
  const input: Record<string, string> = {};
  for (const route of ROUTES) {
    for (const lang of LANGS) {
      const file = `${localize(route.path, lang).slice(1)}index.html`;
      documents.set(join(root, file), html(route, lang, origin));
      input[file.replace(/\/?index\.html$/, '') || 'index'] = join(root, file);
    }
  }

  return {
    name: 'iwpc:routes',
    config: () => ({ build: { rollupOptions: { input } } }),
    resolveId: (id) => (documents.has(id) ? id : null),
    load: (id) => documents.get(id) ?? null,
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const { pathname } = new URL(request.url ?? '/', 'http://localhost');
        const document = documents.get(
          join(
            root,
            pathname.endsWith('/') ? `${pathname}index.html` : pathname
          )
        );
        if (document === undefined) return next();
        server
          .transformIndexHtml(request.url ?? '/', document)
          .then((transformed) => {
            response.setHeader('Content-Type', 'text/html; charset=utf-8');
            response.end(transformed);
          })
          .catch(next);
      });
    }
  };
}
