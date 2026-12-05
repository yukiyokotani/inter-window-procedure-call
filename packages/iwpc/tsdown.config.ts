import { defineConfig } from 'tsdown';

export default defineConfig({
  // One line per public entry point (and per `exports` / `publishConfig`
  // entry in package.json).
  entry: {
    index: 'src/index.ts',
    react: 'src/react/index.ts',
    testing: 'src/testing.ts'
  },
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  // isolatedDeclarations (tsconfig.lib.json): declarations per file.
  tsconfig: 'tsconfig.lib.json',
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
