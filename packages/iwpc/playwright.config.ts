import { defineConfig, devices } from '@playwright/test';

const PORT = 4180;
// `pnpm e2e` runs everything except the slow `*.soak.spec.ts` files (real
// waits for heartbeat timeouts, emulated timer throttling); `pnpm e2e:soak`
// runs only those. CI has a job for each.
const soak = process.env['IWPC_SOAK'] === '1';

/**
 * Real-browser tests of the v1 handshakes (`browser/`): fixture pages served
 * by Vite from source, one parent and one child page, in Chromium, Firefox
 * and WebKit. Playwright rather than Vitest browser mode, because these
 * tests need popups, `noopener`, reloads, closing windows and a second
 * origin, which only a driver of whole browser contexts gives.
 */
export default defineConfig({
  testDir: './browser',
  testMatch: soak ? '**/*.soak.spec.ts' : '**/*.spec.ts',
  testIgnore: soak ? [] : '**/*.soak.spec.ts',
  outputDir: './browser/test-results',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure'
  },
  webServer: {
    command: `pnpm exec vite --config browser/vite.config.ts --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/parent.html`,
    reuseExistingServer: !process.env['CI'],
    timeout: 60_000
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
    { name: 'webkit', use: { ...devices['Desktop Safari'] } }
  ]
});
