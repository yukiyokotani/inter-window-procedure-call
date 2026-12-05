import { defineConfig } from 'tsdown';

export default defineConfig({
  // One line per public entry point, e.g. add `react: 'src/react/index.ts'`
  // here to publish a `./react` subpath.
  entry: { index: 'src/index.ts' },
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  dts: true,
  sourcemap: true,
  clean: true,
  deps: { neverBundle: ['react'] },
  inputOptions: {
    onLog(level, log, defaultHandler) {
      // The hooks carry a 'use client' directive that bundling drops (it is
      // dropped by every bundler); do not warn about it on every build.
      if (log.code === 'MODULE_LEVEL_DIRECTIVE') return;
      defaultHandler(level, log);
    }
  }
});
