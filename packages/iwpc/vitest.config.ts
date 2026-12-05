import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'happy-dom',
    globals: false,
    // src/core/totality.test.ts explores every reachable state (about 4 s alone).
    testTimeout: 30_000,
    include: ['src/**/*.test.{ts,tsx}', 'examples/**/*.test.ts'],
    restoreMocks: true,
    clearMocks: true
  }
});
