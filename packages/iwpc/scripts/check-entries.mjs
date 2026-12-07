// Checks the built entry points (run after `pnpm build`; part of
// `check:package`):
//
// 1. Imports: each entry, with every chunk it loads, may import only the
//    packages listed for it. So `@silurus/iwpc/vue` cannot pull in React,
//    and the core entry pulls in no framework at all. The same holds for
//    the type declarations.
// 2. Size: the core entry with every chunk it loads, and what each other
//    entry adds on top of it (its own file and the chunks the core entry
//    does not load), minified and gzipped, must stay under its limit. The
//    files are minified here, in memory, with the minifier of the build
//    toolchain (oxc, through vite); what is published is not minified and
//    not changed. This is about what an application's bundler ships: the
//    published files carry their comments, so their own gzip size (printed
//    for information) follows how much is commented.
// 3. Directive: `dist/react.js` starts with `'use client'`, so a React
//    Server Components bundler treats the hooks as client code. No other
//    entry carries it: Vue, Solid, Svelte and Angular have no such
//    directive, and the core entry is usable on a server.
//
// One line per entry of tsdown.config.ts.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

import { minifySync } from 'vite';

/**
 * entry → the packages it may import, and its limit in bytes (minified and
 * gzipped). A limit is the size measured when it was last set, plus about
 * 10%: raise it on purpose, with the new measurement, not to make a build
 * pass.
 */
const ENTRIES = {
  // Measured 2026-12 (B, minified and gzipped), with the window tree and
  // its binding hooks:
  // index 30077, testing 822, react 1828, vue 1755, solid 1780,
  // svelte 1667, angular 1802.
  index: { allowed: [], limit: 33_000 },
  testing: { allowed: [], limit: 900 },
  react: { allowed: ['react'], limit: 2_010 },
  vue: { allowed: ['vue'], limit: 1_930 },
  solid: { allowed: ['solid-js'], limit: 1_960 },
  svelte: { allowed: ['svelte'], limit: 1_830 },
  angular: { allowed: ['@angular/core'], limit: 1_980 }
};

const dist = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const IMPORT =
  /(?:^|[\s;])(?:import|export)\s*(?:[^'"()]*?\sfrom\s*)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

/** Every file `file` loads (itself included) and every package they import. */
function closure(file) {
  const files = new Set();
  const packages = new Set();
  const visit = (path) => {
    if (files.has(path)) return;
    files.add(path);
    for (const match of readFileSync(path, 'utf8').matchAll(IMPORT)) {
      const specifier = match[1] ?? match[2];
      if (!specifier.startsWith('.')) packages.add(specifier);
      // A declaration file names its neighbours by their `.js` name.
      else if (path.endsWith('.d.ts'))
        visit(join(dirname(path), specifier.replace(/\.js$/, '.d.ts')));
      else visit(join(dirname(path), specifier));
    }
  };
  visit(file);
  return { files, packages };
}

const allowedBy = (specifier, allowed) =>
  allowed.some(
    (name) => specifier === name || specifier.startsWith(`${name}/`)
  );

/** The gzip size of `files` as built, summed. */
const gzipped = (files) =>
  [...files].reduce(
    (sum, file) => sum + gzipSync(readFileSync(file)).length,
    0
  );

const minifiedSizes = new Map();
/** The gzip size of one built file after minifying it as an ES module. */
function minifiedGzip(file) {
  let size = minifiedSizes.get(file);
  if (size === undefined) {
    const result = minifySync(file, readFileSync(file, 'utf8'), {
      module: true
    });
    if (result.errors.length > 0) {
      throw new Error(`cannot minify ${file}: ${result.errors[0].message}`);
    }
    size = gzipSync(result.code).length;
    minifiedSizes.set(file, size);
  }
  return size;
}
const minifiedGzipped = (files) =>
  [...files].reduce((sum, file) => sum + minifiedGzip(file), 0);

/**
 * Whether the first statement of `source` is the `'use client'` directive.
 * Only comments and blank lines may come before a directive.
 */
function startsWithUseClient(source) {
  const code = source.replace(/^(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/, '');
  return /^(['"])use client\1\s*(?:;|\n)/.test(code);
}

const failures = [];
const core = closure(join(dist, 'index.js'));
for (const [entry, { allowed, limit }] of Object.entries(ENTRIES)) {
  for (const extension of ['js', 'd.ts']) {
    const file = join(dist, `${entry}.${extension}`);
    if (!existsSync(file)) {
      failures.push(`${entry}: dist/${entry}.${extension} is missing`);
      continue;
    }
    const { files, packages } = closure(file);
    for (const specifier of packages) {
      if (!allowedBy(specifier, allowed)) {
        failures.push(
          `${entry}: dist/${entry}.${extension} imports '${specifier}' (allowed: ${allowed.join(', ') || 'nothing'})`
        );
      }
    }
    if (extension !== 'js') continue;
    const directive = startsWithUseClient(readFileSync(file, 'utf8'));
    if (entry === 'react' && !directive) {
      failures.push(
        `react: dist/react.js does not start with the 'use client' directive`
      );
    }
    if (entry !== 'react' && directive) {
      failures.push(
        `${entry}: dist/${entry}.js starts with 'use client' (only the React entry may)`
      );
    }
    const own =
      entry === 'index'
        ? files
        : [...files].filter((path) => !core.files.has(path));
    const size = minifiedGzipped(own);
    const what = entry === 'index' ? 'core' : 'on top of core';
    console.log(
      `${entry.padEnd(8)} ${String(size).padStart(6)} B min+gzip (limit ${limit}, ${what})  ${String(gzipped(own)).padStart(6)} B gzip as published  imports: ${[...packages].join(', ') || '-'}`
    );
    if (size > limit) {
      failures.push(
        `${entry}: ${size} B minified and gzipped is over ${limit}`
      );
    }
  }
}

if (failures.length > 0) {
  console.error(failures.map((failure) => `✗ ${failure}`).join('\n'));
  process.exit(1);
}
