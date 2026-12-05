# web

The demo site for `@silurus/iwpc`, served at <https://iwpc.silurus.dev>.

A Vite multi-page app: every `index.html` below this folder is one route
(`/`, `/counter/postmessage/`, `/counter/postmessage/child/`, ...), so each
route is a real file on static hosting and loads directly by URL. The page
code lives in `src/pages/`. Code snippets in `src/snippets/` are highlighted at
build time by the `?highlight` import (see `vite.config.ts`).

```sh
pnpm dev:web                 # from the repository root
pnpm --filter web build      # output in apps/web/dist
pnpm --filter web preview
```
