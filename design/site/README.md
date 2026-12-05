# iwpc.silurus.dev redesign: plan and three directions

Refs [#34](https://github.com/yukiyokotani/inter-window-procedure-call/issues/34). This folder is a proposal, not the site: three landing-page directions as working static pages, one docs page in each, and the information architecture for the v1 site. Nothing under `apps/web/` or `packages/` is changed.

| Direction | Landing | Docs page | Artifact (private to the owner) |
| --- | --- | --- | --- |
| A. Datasheet | [`datasheet/index.html`](datasheet/index.html) | [`datasheet/docs.html`](datasheet/docs.html) | https://claude.ai/artifact/12FiYKj7jNbzo8W9jAnRpn |
| B. Windows | [`windows/index.html`](windows/index.html) | [`windows/docs.html`](windows/docs.html) | https://claude.ai/artifact/Nw8eW8L5WqqQ82mu3uhoJw |
| C. Manual | [`manual/index.html`](manual/index.html) | [`manual/docs.html`](manual/docs.html) | https://claude.ai/artifact/9RrDraofLWtPGx8pyTcNcJ |

Each page is one self-contained HTML file (inline CSS and JS, Google Fonts only), opens from disk, and has a working language toggle (EN / 日本語; `#ja` opens Japanese) and theme toggle (follows the OS until pressed). Screenshots are in `<direction>/shots/`: landing at 1280 px and 390 px in light and dark, English and Japanese, plus the docs page.

## 1. Audience and what the landing page must prove

Two readers:

1. **A front-end developer deciding in a minute** whether this solves their multi-window problem (a popup dialog, a detached editor, a payment iframe, a dashboard spread over tabs). They scan the headline, the code and one picture.
2. **A developer integrating it**, who lives in the docs: modes, errors, cancellation, React, testing, security.

The landing page has to make the first reader believe three things, each with proof on the page rather than adjectives:

| Belief | Proof shown |
| --- | --- |
| **"This is the API I want: a typed `await` across windows."** | The real 30-second example from the README (contract → parent → child, unchanged), the one-line install, the list of what it connects (popup, tab, iframe, `noopener`, custom transport), and a live demo. |
| **"It will not hang or lie to me when windows reload, close or race."** | The verification story with real numbers from `packages/iwpc/spec/README.md`: **1,248,242** distinct states over **7** TLC configurations; **9** properties, each with a mutant that the checker catches (**9/9**); **11** protocol rules (R1–R11) the model added to the design; the real `step()` explored against the model reaches exactly TLC's state count and depth in **7/7** configs; rechecked in CI on every PR (`check.sh --all` ≈ 80 s, `test:model` ≈ 50 s). And one **real counterexample**: rule R7's trace (mutant `MutantNoHeal`): load 1's `$/connect 1:1` is delayed, the child reloads, load 2 connects on port B, the late 1:1 arrives with a new id so the parent accepts it, closes B and answers on C; without R7 load 2 ignores the foreign answer and both sides stay "connected" with nothing getting through (HandshakeConverges violated). Also the honest limits: bounds, and "the model proves the state machine, not the browser". |
| **"It is cheap and safe to adopt."** | Zero runtime dependencies, MIT, any Standard Schema library (zod / valibot / ArkType mixed in one contract), the receiver validates, three entry points (core, `/react`, `/testing`), a migration guide from 0.x. |

Bundle size is not shown anywhere: there is no measured number in the repo yet. Add one (e.g. from the release build) before claiming it.

## 2. Information architecture

### Page tree and URLs

English at the root, Japanese mirrored under `/ja/` with the same slugs. Every page is a real static HTML file so it works on GitHub Pages by direct URL.

```
/                                   landing                    /ja/
/demos/                             demo index                 /ja/demos/
/demos/counter/window/              counter, MessagePort       /ja/demos/counter/window/
/demos/counter/noopener/            counter, noopener          …
/demos/dialog/{window,noopener}/    async return values
/demos/fanout/{window,noopener}/    fan-out
/docs/getting-started/
/docs/contracts/                    contracts and validation
/docs/connections/                  connection modes and transports
/docs/errors/
/docs/cancellation/                 cancellation and timeouts (heartbeat)
/docs/reload/                       reload and reconnect
/docs/bus/
/docs/react/
/docs/testing/
/docs/security/
/docs/api/                          API reference (the issue asks for one)
/docs/migration/                    migrating from 0.x
/verification/                      how it is verified (top-level: it is the headline)
/changelog/                         from packages/iwpc/CHANGELOG.md
```

The demo child pages stay language-neutral or take the parent's language from a query parameter. The current paths (`/counter/postmessage/`, `/counter/broadcast/`, …) are covered by `apps/web/e2e`: either keep them, or keep them as tiny redirect pages and update the e2e suite in the same PR. 0.x names (`postmessage`, `broadcast`) no longer match v1's vocabulary (window / `noopener`), which is why new slugs are proposed.

### Navigation

- Top bar: logo, Docs, Demos, Verification, GitHub, language switch (goes to the same page in the other language, not to the home page), theme.
- Docs: left sidebar in four groups (Start: getting started, contracts, connections · Behaviour: errors, cancellation, reload · More: bus, React, testing, security · Reference: API, verification, migration, changelog), "on this page" table of contents on wide screens, previous/next at the bottom, "edit on GitHub".
- Each behaviour page names the model properties that back it ("Backed by the model: `EventualSettle`, `CancelIsSafe` …", as in direction A's docs page), linking to `/verification/`.

### Authoring, keeping EN and JA in sync, type-checked samples

- **MDX through `@mdx-js/rollup` inside the existing Vite multi-page build.** One file per page per language: `apps/web/content/en/docs/cancellation.mdx`, `apps/web/content/ja/docs/cancellation.mdx`. React components are available in prose (callouts, the live playground, diagrams).
- **No code in MDX.** Samples are imported, never typed into prose: `<Example file="cancellation.ts" />` reads `packages/iwpc/examples/*.ts` (type-checked by the package's `tsconfig.json`; `readme.test.ts` keeps the README's code fences identical to them) or site-only files under `apps/web/src/examples/` covered by the web app's `tsc --noEmit`, and highlights them with the existing `?highlight` Vite plugin. EN and JA show the same file, so code cannot drift between languages or from the README.
- **Sync check in CI** (`apps/web/scripts/check-i18n.ts`, ~80 lines): every EN page has a JA page; both have the same explicit heading ids (`## Timeouts {#timeouts}`) and the same `<Example>` list; the JA frontmatter records the git hash of the EN file it translates, and a newer EN file fails CI (or shows a "translation may be out of date" banner, owner's choice).
- **Static HTML.** Vite's multi-page mode needs one HTML entry per page: generate the entries from the content folder in `vite.config.ts` and prerender each page at build time with `react-dom/server` (a ~150-line script) so docs are real HTML without JS and work on Pages by direct URL.
- **Cost:** dev dependencies `@mdx-js/rollup` (+ `remark-gfm`), about 250–350 lines of config, prerender and check scripts, one MDX component set. No runtime dependency added to the site beyond React, which it already has. About 32 pages × 2 languages: the build stays in seconds.

### Search

Static, built with the site: a JSON index per language of page titles, headings and section text (tens of KB for ~16 docs pages), searched in the browser with ⌘K / `/` (direction C shows the interaction). Japanese has no spaces, so index it by character bigrams; no dependency needed at this size. Pagefind is an alternative; check its Japanese segmentation before choosing it.

### What stays only in the README

The README stays the complete, offline, npm-facing reference: badges, install, the 30-second example, the API tables, errors, migration table and security notes. The site is the narrative version with diagrams, the demos and the Japanese translation; both import the same example files, so neither can go stale silently. The spec's internals (the action ↔ `step` mapping table, the bounds table, the per-config TLC times) stay in `packages/iwpc/spec/README.md`; `/verification/` summarises and links to it rather than copying it.

### An in-page live demo (no popup)

v1 can `attach()` to an iframe, so the landing page can host a real, same-origin `/embed/playground/` iframe and drive it with iwpc: call, invalid params, abort, reload. No popup blocker, works on phones, and Playwright can test it like the existing demos. Direction B's hero shows the interaction (simulated in the mockup); it fits any direction (in A as a "try it" figure next to §1; in C under the quick start). The popup demos remain for what only popups show (`noopener`, fan-out).

## 3. The three directions

### A. Datasheet: lead with the proof

The page is a component datasheet on engineering paper: grid-paper hero, "Fig. 1" is the real `MutantNoHeal` counterexample drawn as a sequence diagram, a row of the verification numbers, then numbered sections (§1 what it is, §2 the nine properties as a table with "harm if broken" and the mutant caught, §3 connection modes, §4 demos, §5 install). White and ink, one blue for "holds", one red for "violated"; IBM Plex Sans / Sans JP / Mono, which set Japanese well. The docs page is a manual chapter with margin notes naming the model properties and rules behind each claim.

- **For:** the only direction whose look comes from the library's distinctive fact; the verification is not a badge but the first picture. Credible to the engineers it targets; quiet, fast, easy to build with Tailwind; ages well.
- **Against:** the counterexample asks for 20 seconds of attention, so a visitor who only wants "what is it" must read past it (the headline and code above the fold mitigate this). Less fun; no motion beyond the dashed "in flight" message.

### B. Windows: show the windows talking

The page is a small desktop. The hero is a working two-window playground: call `greet`, send bad params (the receiver rejects it, `-32602`), start a slow call and abort it (`$/cancel` reaches the handler), reload the child (`$/bye`, `reconnecting`, `$/connect`, same `Peer`), with the JSON-RPC messages flying along the wire and logged below. Verification is a six-panel storyboard of the same counterexample. Sunflower field, ink outlines and offset shadows, tomato for requests and cobalt for answers; Nunito + M PLUS Rounded 1c. The docs page puts a replayable animated scene next to the text it explains.

- **For:** explains the product in five seconds without reading; the most memorable; the playground becomes real with an iframe and doubles as an e2e target.
- **Against:** the most work to build and maintain (animations per concept, two fonts, JS-heavy hero); the playful voice undersells "formally verified" to some readers; the rounded type is less suited to long reference pages; yellow fields need care in dark mode.

### C. Manual: docs-first

The landing page is the documentation's front page: the docs shell (sidebar, ⌘K search, language, theme) is there from the first second; a one-line definition, install tabs, the quick start as tabbed files next to a small handshake diagram, "where to next" cards, a compact verification panel (numbers + the counterexample as a six-step trace) and the demo list. White and near-black with one teal; Geist (continuity with today's site) + Noto Sans JP. The docs page is a classic three-column page with "on this page".

- **For:** fastest path for the integrating developer; the cheapest to build and the most scalable as docs grow; search is first-class.
- **Against:** looks like many good developer-tool sites, so it says little about what makes iwpc different; the verification story is one panel among others; the first reader gets less of a "why this one".

## 4. Recommendation

**A, Datasheet,** with two borrowings: the **real iframe playground** from B as a figure in §1, and **⌘K static search** from C in the docs shell.

- The headline of v1 is that the protocol was specified and model-checked before it was written, and that the code is checked against the model on every PR. A makes that the first picture, with a real trace and real numbers, which no other library page in this space can show. B and C can only add it as a section.
- Its docs page turns that into a reading habit: each behaviour page says which property backs it. That is useful, not decoration.
- It is the cheapest of the two distinctive directions to build and keep consistent across ~32 pages in two languages; Plex Sans JP gives the Japanese pages a matching voice.
- Risk to watch: a visitor who does not care about TLA+. The headline, install and the three-file example stay above the fold or right below it, and the playground gives them something to do.

If the owner prefers the friendlier voice, B is the alternative; C is the safe fallback if build time is the constraint.

## 5. Questions for the owner before implementation

1. Which direction (or A with B's playground and C's search, as recommended)?
2. URLs: is `/` English + `/ja/…` Japanese right, and should the browser's language redirect `/` to `/ja/` on the first visit (it needs a small script on a static host) or only the switch?
3. Demo URLs: move to `/demos/<demo>/{window,noopener}/` with redirect pages from the 0.x paths, or keep the current paths?
4. Japanese translation of docs: is a stale translation allowed to ship with a banner, or must CI block until it is updated?
5. Changelog in Japanese, or English only on both sides?
6. Should the landing page's live playground be built in the first implementation PR, or follow later?
7. Is "API reference" generated from the types (e.g. TypeDoc output restyled) or hand-written tables like the README's?

## How the mockups were checked

- Rendered with Playwright (Chromium) at 1280×800 and 390×844, light and dark, English and Japanese; no horizontal overflow at either width.
- axe-core 4.10 (WCAG 2 A/AA rules + best practices) on all 48 combinations of page × theme × width × language: 0 violations after fixes (focusable code blocks, landmark structure, tablist children, code-block contrast in B's light theme).
- B's playground was clicked through (call, bad params, slow call + abort, reload) with no console errors.
- Not checked: Safari / Firefox, screen readers by hand, contrast of text inside SVG figures (axe does not measure it). Some secondary controls (copy buttons, docs sidebar links) are 32–36 px tall rather than 44 px; fix in the implementation.
- The playground in B is a simulation written for the mockup (ids shortened); it does not run iwpc. The implementation should run the real library against an iframe.
