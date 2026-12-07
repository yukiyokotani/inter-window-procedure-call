import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Serves the fixture pages of the real-browser tests (`browser/pages`),
 * importing the library from source. Not the demo site.
 */
export default defineConfig({
  root: resolve(here, 'pages'),
  appType: 'mpa',
  // All interfaces: the specs reach it as 127.0.0.1 and, for a second
  // origin, as localhost.
  // A sandboxed frame (opaque origin) fetches its module scripts with
  // `Origin: null`; Vite's default CORS policy only allows localhost.
  server: {
    host: true,
    cors: { origin: [/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/, 'null'] }
  },
  logLevel: 'warn'
});
