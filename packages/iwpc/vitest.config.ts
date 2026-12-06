import { fileURLToPath } from 'node:url';

import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';

const file = (path: string): string =>
  fileURLToPath(new URL(path, import.meta.url));

/**
 * The Solid binding's client tests (`src/solid/*.client.test.ts`) need the
 * browser build of solid-js; Node resolves the package to its server build,
 * where effects do not run. Each of these projects points `solid-js` at one
 * browser development build, so the same test file runs against Solid 2
 * and Solid 1. Everything else, the Solid server test included, runs in
 * the default project with Node's own resolution (Solid 2's server build).
 */
const SOLID_CLIENT = 'src/solid/*.client.test.ts';
const SOLID_SERVER = 'src/solid/*.server.test.ts';
const solid = (
  name: string,
  major: '1' | '2',
  build: string,
  include: string
) => ({
  extends: true as const,
  resolve: { alias: { 'solid-js': file(build) } },
  test: { name, include: [include], env: { IWPC_SOLID_MAJOR: major } }
});

/**
 * The Svelte binding. Its store tests (`src/svelte/*.stores.test.ts`) need
 * no compiler: they run in the default project on Svelte 5 and in `svelte-4`
 * with `svelte/store` pointed at Svelte 4. The component tests need the
 * Svelte compiler (the plugin) and run on Svelte 5 only: `svelte-5` with the
 * browser build (`mount`), `svelte-5-server` with the server build
 * (`render`), in Node.
 */
const SVELTE_STORES = 'src/svelte/*.stores.test.ts';
const SVELTE_CLIENT = 'src/svelte/*.client.test.ts';
const SVELTE_SERVER = 'src/svelte/*.server.test.ts';

export default defineConfig({
  test: {
    environment: 'happy-dom',
    globals: false,
    // src/core/totality.test.ts explores every reachable state (about 4 s alone).
    testTimeout: 30_000,
    restoreMocks: true,
    clearMocks: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'iwpc',
          include: ['src/**/*.test.{ts,tsx}', 'examples/**/*.test.ts'],
          exclude: [SOLID_CLIENT, SVELTE_CLIENT, SVELTE_SERVER],
          env: { IWPC_SOLID_MAJOR: '2', IWPC_SVELTE_MAJOR: '5' }
        }
      },
      solid(
        'solid-2',
        '2',
        'node_modules/solid-js/dist/solid.dev.js',
        SOLID_CLIENT
      ),
      solid(
        'solid-1',
        '1',
        'node_modules/solid-js-v1/dist/dev.js',
        SOLID_CLIENT
      ),
      // The default project runs the server test against Solid 2's server
      // build (what Node resolves); this one runs it against Solid 1's.
      solid(
        'solid-1-server',
        '1',
        'node_modules/solid-js-v1/dist/server.js',
        SOLID_SERVER
      ),
      {
        extends: true,
        resolve: {
          alias: {
            'svelte/store': file(
              'node_modules/svelte-v4/src/runtime/store/index.js'
            )
          }
        },
        test: {
          name: 'svelte-4',
          include: [SVELTE_STORES],
          env: { IWPC_SVELTE_MAJOR: '4' }
        }
      },
      {
        extends: true,
        plugins: [svelte({ configFile: false })],
        resolve: { conditions: ['browser'] },
        test: { name: 'svelte-5', include: [SVELTE_CLIENT] }
      },
      {
        extends: true,
        plugins: [svelte({ configFile: false })],
        test: {
          name: 'svelte-5-server',
          include: [SVELTE_SERVER],
          environment: 'node'
        }
      }
    ]
  }
});
