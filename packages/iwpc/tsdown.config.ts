import { defineConfig } from 'tsdown';

export default defineConfig({
  // One line per public entry point (and per `exports` / `publishConfig`
  // entry in package.json).
  entry: {
    index: 'src/index.ts',
    react: 'src/react/index.ts',
    vue: 'src/vue/index.ts',
    solid: 'src/solid/index.ts',
    svelte: 'src/svelte/index.ts',
    angular: 'src/angular/index.ts',
    testing: 'src/testing.ts'
  },
  format: 'esm',
  platform: 'neutral',
  target: 'es2022',
  // isolatedDeclarations (in tsconfig.build.json) makes tsdown emit the .d.ts
  // with oxc instead of the deprecated TypeScript 7.0 `tsgo` generator.
  tsconfig: 'tsconfig.build.json',
  dts: true,
  sourcemap: true,
  clean: true,
  deps: {
    neverBundle: ['react', 'vue', 'solid-js', /^svelte(\/|$)/, /^@angular\//]
  },
  outputOptions: {
    // Bundling drops the 'use client' directive of the hook modules (every
    // bundler drops module-level directives), so it is put back on the
    // React entry, the file a server component would import.
    // scripts/check-entries.mjs asserts it is the first statement.
    banner: (chunk) =>
      chunk.isEntry && chunk.name === 'react' ? "'use client';" : ''
  },
  inputOptions: {
    onLog(level, log, defaultHandler) {
      // Expected: see `outputOptions.banner` above.
      if (log.code === 'MODULE_LEVEL_DIRECTIVE') return;
      defaultHandler(level, log);
    }
  }
});
