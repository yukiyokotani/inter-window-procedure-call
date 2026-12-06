// Checks the built entry points (run after `pnpm build`; part of
// `check:package`):
//
// 1. Imports: each entry, with every chunk it loads, may import only the
//    packages listed for it. So `@silurus/iwpc/vue` cannot pull in React,
//    and the core entry pulls in no framework at all. The same holds for
//    the type declarations.
// 2. Size: what a binding adds on top of the core entry (its own file and
//    the chunks the core entry does not load), gzipped as built (not minified),
//    must stay under its limit.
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

/** entry → the packages it may import, and its gzip limit in bytes. */
const ENTRIES = {
  // The #82 hardening (per-caller parent() facades, one bus channel per
  // name, option checks, the handler cap) took it from about 29 kB to
  // 31 kB, and the window tree (src/tree, src/core/tree) added about 13 kB,
  // both in 2026-12. Measured unminified, comments included.
  index: { allowed: [], limit: 46_000 },
  testing: { allowed: [], limit: 1_500 },
  react: { allowed: ['react'], limit: 5_000 },
  vue: { allowed: ['vue'], limit: 5_000 },
  solid: { allowed: ['solid-js'], limit: 5_000 },
  svelte: { allowed: ['svelte'], limit: 5_000 },
  angular: { allowed: ['@angular/core'], limit: 5_000 }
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

const gzipped = (files) =>
  [...files].reduce(
    (sum, file) => sum + gzipSync(readFileSync(file)).length,
    0
  );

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
    const size = gzipped(own);
    const line = `${entry.padEnd(8)} ${String(size).padStart(6)} B gzip (limit ${limit})  imports: ${[...packages].join(', ') || '-'}`;
    console.log(line);
    if (size > limit)
      failures.push(`${entry}: ${size} B gzip is over ${limit}`);
  }
}

if (failures.length > 0) {
  console.error(failures.map((failure) => `✗ ${failure}`).join('\n'));
  process.exit(1);
}
