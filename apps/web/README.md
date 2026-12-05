# web

The demo site for `@silurus/iwpc`, served at <https://iwpc.silurus.dev>.

A Vite multi-page app with one HTML document per route and language, so every
URL is a real file on static hosting and loads directly.

- **Routes** are data in `src/site.ts`. There are no `index.html` files in the
  source tree: `vite/routes.ts` generates one per route and language at build
  time, with the right `lang`, title, description, canonical URL and
  `hreflang` links.
- **Languages**: English is served at the route's own path (`/docs/errors/`),
  Japanese at the same path below `/ja/` (`/ja/docs/errors/`). A page reads its
  language from `<html lang>` (`src/lib/i18n.ts`); both languages share one
  entry module in `src/pages/`.
- **Docs** are Markdown in `src/docs/content/<slug>.<lang>.md`, compiled by the
  `?doc` import (`vite/docs.ts`). A page may not contain TypeScript of its own:
  `<!-- example: name -->` pulls in `packages/iwpc/examples/<name>.ts`, which
  the package type-checks and compares against its README. A `ts` fence fails
  the build.
- **Verification facts** (property names, configurations, state counts,
  mutants, CI commands) are read from `packages/iwpc/spec/`,
  `packages/iwpc/src/core/README.md` and `.github/workflows/` at build time by
  `vite/spec.ts`, so the pages cannot drift from the repository. The Japanese
  wording per property lives in `src/docs/verification-ja.ts`; the build fails
  when an entry is missing or no longer matches a property in the spec.
- **Demo code** shown on each demo page is real, type-checked source in
  `src/snippets/<demo>/` (the `contract.ts` files are also what the demo runs
  on), highlighted at build time by the `?highlight` import
  (`vite/highlight.ts`).

```sh
pnpm dev:web                 # from the repository root
pnpm --filter web build      # output in apps/web/dist
pnpm --filter web preview
```
