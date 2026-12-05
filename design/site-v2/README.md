# Site redesign v2: "Reachable"

One direction for the new iwpc site (issue #34), built as working static pages.
Nothing here is the real site: it is a proposal to judge before implementation.

| Page | File | What it shows |
| --- | --- | --- |
| Landing | `index.html` | hero plate, API in three files, guarantees, verification, demos, install |
| Docs page | `docs.html` | "Cancellation and timeouts": sidebar, code, figure, callouts, table, on-page nav |
| Demo shell | `demo.html` | "Async return values": two windows, the wire between them, message log |

Open the files directly (no build step), or serve the folder. `#ja` / `#en`
selects the language; the toggle in the header switches theme. Screenshots are
in `shots/` (full pages, 1280 and 390 wide, EN and JA, light and dark) and
`shots/closeups/` (2× to 4× crops). Still exports of the plates are in `stills/`.

## The concept

iwpc's distinguishing fact is that its connection protocol was specified in TLA+
and model-checked before it was implemented. So the image is the proof:
**every grain is one reachable state of the protocol model.**

- **Fig. 1, the hero plate.** The 134,844 reachable states of `Iwpc.cfg`, one
  grain each. Left to right is the number of steps from the initial state
  (depth 0 to 28). Within a depth, states are ranked from the centre outward:
  both windows connected on one transport (accent), on the way, one side ended.
  The spread of a depth grows with the number of states at that depth. The
  shape is data, not decoration: a single state fans out, peaks around depth
  16, and closes again; the accent spine is the set of states in which a call
  can be made.
- **Fig. 2, small multiples.** The seven configurations CI checks, drawn on one
  scale (one grain is 40 states).
- **The wire.** The second image type: a message is a packet of grains moving
  between two square ports, dense at the head and thinning behind. Direction is
  read from the shape, so there are no arrows anywhere on the site. An accent
  packet is a message that settles a call.

The counts are real. `assets/states.js` holds, for each configuration, the
number of states per depth and class, produced by running the repository's own
explorer (`packages/iwpc/src/core/model/explorer.ts`) with an observe hook that
reports depth; `tools/dump-levels.ts` is that script (it needs a scratch copy of
the explorer with the hook, so it is a record of the method, not a runnable
tool yet). All seven totals equal the TLC state counts in
`packages/iwpc/spec/README.md`. Positions inside a depth are drawn from a
seeded generator, so every load paints the same picture.

## What was taken from the references

Mood and principles only; no layout, asset or text is copied.

**WIRED.jp, Innovation Awards.** A white page that lets one generative image
carry the atmosphere, with type set straight over it. Very large, wide Latin
display words next to small, tracked Japanese. Thin rules instead of boxes, a
lot of empty space, colour only inside the image. Taken: the image-led hero,
the wide grotesque for display, hairline rules, and pairing a Latin grotesque
with Zen Kaku Gothic New.

**WIRED.jp, featuring AI.** Imagery that is grainy and in motion, a title that
erodes into grain, small monospaced uppercase labels with wide tracking, an
interface that is almost colourless. Taken: grain as the material of every
image, the 11px tracked mono label as the only "chrome", one accent colour.

**Radix.** Code visible in the hero; docs with a quiet sidebar and a clear
active state, a demo above its code, compact tables with code chips, an
on-page nav, the sidebar folding into a menu on a phone. Taken: that docs
anatomy and its restraint. Not taken: its serif display or its rounded cards.

## Identity rules

**Colour.** Two neutrals and one accent, in both themes.

| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--bg` | `#f4f5f6` | `#090a0d` | page |
| `--ink` | `#0b0c10` | near white (see `site.css`) | text, ports, grains |
| `--accent` | `#2230f0` | `#8c98ff` | connected, holds, settled; links; focus |

The accent always means "connected / the property holds / the call settled".
It is never decoration, and there is no second hue. Red is avoided because it
reads as an error. Secondary text and rules are steps of the ink
(`--ink-2`, `--ink-3`, `--line`, `--line-2`); see the top of `assets/site.css`.

**Type.**

- Archivo (variable width and weight): display at width 112 to 125 and weight
  620 to 700 with tight tracking; text at normal width.
- Zen Kaku Gothic New for Japanese, weights 400, 500, 700.
- Geist Mono for code, labels, figures and anything that is an identifier.
- Labels: mono, 11px, uppercase, tracked 0.08em, weight 400.
- Code blocks are two-tone: weight for keywords, the accent for literals,
  `--ink-3` for comments.

**Japanese.** Japanese is set on its own scale (`html[lang='ja']` variables):
smaller headings and body (h1 32 to 56px against 40 to 68px, body 15px),
line-height 1.9 for body,
`font-feature-settings: 'palt'` with 0.035em tracking, `line-break: strict`,
`text-autospace` for mixed script, and `word-break: auto-phrase` on headings
and short labels so a line never ends inside a phrase. Where a break must be
exact, the phrase is wrapped in `<span class="nb">`. Latin runs inside
Japanese keep Archivo. Code and labels are excluded from `palt`.

**Grid and rhythm.** A 12-column grid, 1240px content width, 40px side margin
(20px on a phone), spacing in multiples of 8px. Sections are separated by
hairlines and 4 to 8rem of space (fluid); a
section starts with a label in columns 1 to 3 and its heading from column 4.
Radius is 2px everywhere. Grains, ports and bullets are squares.

**Images.** Only two kinds: a plate (states) and a wire (messages). Every
figure has a caption that says what one grain stands for. No arrows, no icons
beyond the chevron and the theme toggle, no gradients, no shadows.

**Motion.**

- The plate reveals once, left to right, in about three seconds; afterwards a
  faint front crosses it every 18 seconds and the grains drift by about a
  pixel. Wires play while visible; card thumbnails play on hover.
- With `prefers-reduced-motion`, everything is a still frame.
- Canvases stop when off-screen or when the tab is hidden.
- On a narrow screen the plate draws one grain per three states, and the
  caption says so.
- The plate is WebGL points with a 2D canvas fallback; grains are whole device
  pixels at any pixel ratio.

**Extending to about 30 pages in two languages.** Every page is built from the
parts on these three pages: label, heading, lede, prose, code block with file
name and copy, figure with caption, callout (note / changed in v1 / backed by
the model), table (two columns stack on a phone, wider ones scroll with a fixed
first column), property chips, pager, on-page nav. A page gets at most one
plate or wire figure, and only if it shows something the text states. Both
languages are authored side by side per page; the mock keeps both in the DOM
with `lang` attributes, the real site should emit one language per URL.

## Finishing pass: what was checked

- All 24 combinations (3 pages × 390 and 1280 × EN and JA × light and dark):
  axe-core (WCAG 2 A/AA, 2.1 AA, best practices) reports no violations; no
  horizontal overflow; no console errors; every link and button is at least
  24px in both dimensions. `tools/check.mjs` repeats this.
- Full pages read at 1× and tiled; hero, wire, multiples, property table,
  demo cards, docs figure, callout and demo stage read at 2× to 4×.
- Headings and short labels in both languages for orphaned words; fixed in the
  hero label, the docs figure ends, the pager, the demo placeholder and the
  connection-mode switch.
- Tables on a phone: no clipped code; two-column tables stack.
- Plate at device pixel ratio 1, 2 and 3: grains sharp, no blur, nothing cut at
  the canvas edge. Plate while animating and in its reduced-motion still.
- Focus rings (2px accent, 3px offset) on every control type in both themes;
  hover states of buttons, links and cards; selection colour.
- Favicon (`favicon.svg`, follows the colour scheme) and social card
  (`og.png`, source `tools/og.html`).

Not checked: Safari and Firefox (everything was rendered in Chromium with a
software GPU), real phones, frame rate on low-end hardware, screen readers by
hand. `word-break: auto-phrase` is Chromium-only today; other browsers fall
back to ordinary Japanese line breaking, which is correct but can leave a
short last line. The demo page is a scripted simulation and only `confirm()`
is wired.

## Tools

Run from this folder with the repository's Playwright
(`PLAYWRIGHT=<repo>/node_modules/.pnpm/playwright@<version>/node_modules/playwright`).

- `tools/check.mjs`: axe, overflow, console errors, target sizes (`AXE=` path to `axe.min.js`).
- `tools/shoot.mjs <dir>` then `tools/stitch.py <dir>`: full-page screenshots.
- `tools/crop.mjs <out> <page> <selector> [lang] [theme] [width] [scale]`: close-ups.
- `tools/stills.mjs`: `og.png` and `stills/`.

## Open questions, with a recommendation each

1. **URL scheme.** English at `/`, Japanese at `/ja/`, same paths below.
   Recommended: yes. English stays canonical, `hreflang` links the pair, and
   the language switch goes to the same page in the other language.
2. **Do demo URLs change?** Recommended: move the demos under `/demos/…` in
   both languages and redirect the current paths, because the popups' own URLs
   are part of what the demos show and should not carry a language segment
   twice. Keep the child pages language-neutral.
3. **Stale translations.** Recommended: English is the source. Each Japanese
   page records the commit of the English page it was translated from; CI
   compares and, when the English page is newer, the Japanese page shows a
   one-line notice linking to the English version. A stale page is still
   published.
4. **Changelog language.** Recommended: English only, linked from both
   languages. The migration guide is translated.
5. **Does the in-page iframe playground ship in the first implementation PR?**
   Recommended: no. Ship the three popup demos in the new shell first; the
   playground needs its own sandboxing and CSP decisions and should be a
   second PR.
6. **API reference: generated or hand-written?** Recommended: generated from
   the TypeScript declarations for signatures and types, with hand-written
   prose and examples around them, so the signatures cannot drift from the
   package.

Two new questions from this round:

7. **Fonts.** The mock loads Archivo, Zen Kaku Gothic New and Geist Mono from
   Google Fonts. Recommended for the real site: self-host subsets, with
   `font-display: swap`.
8. **States data.** Recommended: generate `states.js` in CI from the explorer
   (add the depth hook to `explorer.ts` behind an option) so the plate can
   never disagree with the model.
