// Regenerates the raster icons from `public/icon.svg`, the one source of the
// icon: `public/favicon.ico` (16, 32, 48, 64 px) and
// `public/apple-touch-icon.png` (180 px). Run it after the path changes:
//
//   pnpm --filter web run favicon
//
// The design is the icon in white on a tile of the site's dark background,
// with 15% padding on each side. The tile of the favicon has rounded corners
// (20% of the size); the apple-touch icon is square, because iOS rounds it
// itself. `test-results/favicon/` (git-ignored) gets a PNG of every size.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from '@playwright/test';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BACKGROUND = '#09090b'; // `--background` of the dark theme, hsl(240 10% 3.9%)
const FOREGROUND = '#fafafa';
const PADDING = 0.15;
const RADIUS = 0.2;

const d = / d="([^"]+)"/.exec(
  readFileSync(join(root, 'public/icon.svg'), 'utf8')
)?.[1];
if (d === undefined) throw new Error('public/icon.svg has no path');

const tile = (
  size,
  radius
) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}" style="display:block">
  <rect width="64" height="64" rx="${64 * radius}" fill="${BACKGROUND}"/>
  <path fill="${FOREGROUND}" transform="translate(${64 * PADDING} ${64 * PADDING}) scale(${1 - 2 * PADDING})" d="${d}"/>
</svg>`;

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
const render = async (size, radius) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<body style="margin:0;background:transparent">${tile(size, radius)}</body>`
  );
  return page.screenshot({ omitBackground: true });
};

const preview = join(root, 'test-results/favicon');
mkdirSync(preview, { recursive: true });

const sizes = [16, 32, 48, 64];
const images = [];
for (const size of sizes) {
  const png = await render(size, RADIUS);
  writeFileSync(join(preview, `favicon-${size}.png`), png);
  images.push(png);
}
const touch = await render(180, 0);
writeFileSync(join(preview, 'apple-touch-icon.png'), touch);
writeFileSync(join(root, 'public/apple-touch-icon.png'), touch);
await browser.close();

// An ICO file: a 6-byte header, one 16-byte entry per image, then the PNGs.
const header = Buffer.alloc(6 + 16 * images.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach((png, index) => {
  const entry = 6 + 16 * index;
  header.writeUInt8(sizes[index], entry);
  header.writeUInt8(sizes[index], entry + 1);
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(png.length, entry + 8);
  header.writeUInt32LE(offset, entry + 12);
  offset += png.length;
});
writeFileSync(
  join(root, 'public/favicon.ico'),
  Buffer.concat([header, ...images])
);
