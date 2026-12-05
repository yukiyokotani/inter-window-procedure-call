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
  server: { host: true },
  logLevel: 'warn'
});
