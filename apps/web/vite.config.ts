import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { docs } from './vite/docs';
import { highlight } from './vite/highlight';
import { routes } from './vite/routes';
import { spec } from './vite/spec';

const root = dirname(fileURLToPath(import.meta.url));
const repository = resolve(root, '../..');

export default defineConfig({
  // The custom domain serves the site from the root.
  base: '/',
  // Unknown URLs are real 404s, as on GitHub Pages (no SPA fallback).
  appType: 'mpa',
  plugins: [
    // One HTML document per route and language, from `src/site.ts`.
    routes(root),
    // `?highlight`: a source file as highlighted HTML.
    highlight(),
    // `?doc`: a Markdown page, its code taken from the library's examples.
    docs(resolve(repository, 'packages/iwpc/examples')),
    // `virtual:iwpc-spec`: the protocol model's facts, read from the spec.
    spec(repository),
    react(),
    tailwindcss()
  ],
  resolve: {
    alias: { '@': resolve(root, 'src') }
  }
});
