import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Lang } from '../src/site';

/**
 * Framework versions for the documentation, read from the library package so
 * that the pages cannot drift from it:
 *
 * - supported: the `peerDependencies` range of `packages/iwpc/package.json`;
 * - tested: the versions its tests install (`devDependencies`, or the
 *   workspace catalog for `catalog:` entries), as major.minor.
 *
 * A Markdown page writes `{{supported:react}}`, `{{range:react}}` and
 * `{{tested:react}}`. An unknown token or a range this file cannot put into
 * words fails the build.
 */
const FRAMEWORKS = {
  angular: { name: 'Angular', peer: '@angular/core', dev: ['@angular/core'] },
  react: { name: 'React', peer: 'react', dev: ['react'] },
  solid: { name: 'Solid', peer: 'solid-js', dev: ['solid-js-v1', 'solid-js'] },
  svelte: { name: 'Svelte', peer: 'svelte', dev: ['svelte-v4', 'svelte'] },
  vue: { name: 'Vue', peer: 'vue', dev: ['vue'] }
} as const;

type Framework = keyof typeof FRAMEWORKS;

const fail = (message: string): never => {
  throw new Error(`iwpc:versions: ${message}`);
};

/** `1.9.0` → `1.9`, `20.0.0` → `20`. */
const trim = (version: string) => version.replace(/(\.0)+$/, '');

const list = (items: string[], lang: Lang) =>
  items.join(lang === 'ja' ? ' と ' : ' and ');

/** `>=18` → "18 or later"; `^1.9.0 || ^2.0.0` → "1.9 and 2". */
function words(range: string, lang: Lang): string {
  const parts = range.split('||').map((part) => part.trim());
  const from = /^>=([\d.]+)$/.exec(range.trim());
  if (from?.[1] !== undefined) {
    return lang === 'ja'
      ? `${trim(from[1])} 以降`
      : `${trim(from[1])} or later`;
  }
  return list(
    parts.map((part) => {
      const caret = /^\^([\d.]+)$/.exec(part);
      return caret?.[1] !== undefined
        ? trim(caret[1])
        : fail(`cannot put the range "${range}" into words`);
    }),
    lang
  );
}

export interface Versions {
  /** Replaces the `{{…}}` tokens of a Markdown page. */
  fill(markdown: string, lang: Lang, file: string): string;
  /** The short form beside a page title: "18+", "1.9 / 2". Not a framework: undefined. */
  label(slug: string): string | undefined;
  /** "React 18 or later (tested on 19.3)", the form the package README uses. */
  readmeLine(framework: Framework): string;
  frameworks: Framework[];
}

export function versions(packageRoot: string): Versions {
  const pkg = JSON.parse(
    readFileSync(join(packageRoot, 'package.json'), 'utf8')
  ) as {
    peerDependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  const workspace = readFileSync(
    join(packageRoot, '../../pnpm-workspace.yaml'),
    'utf8'
  );

  const range = (framework: Framework) =>
    pkg.peerDependencies?.[FRAMEWORKS[framework].peer] ??
    fail(`no peer dependency for ${framework}`);

  const tested = (framework: Framework, lang: Lang) =>
    list(
      FRAMEWORKS[framework].dev.map((name) => {
        let spec =
          pkg.devDependencies?.[name] ?? fail(`no dev dependency ${name}`);
        if (spec === 'catalog:') {
          spec =
            new RegExp(`^  ${name}: (\\S+)$`, 'm').exec(workspace)?.[1] ??
            fail(`${name} is not in the workspace catalog`);
        }
        const version = /(\d+)\.(\d+)\.\d+$/.exec(spec);
        return version
          ? `${version[1]}.${version[2]}`
          : fail(`cannot read a version from "${spec}" (${name})`);
      }),
      lang
    );

  const value = (kind: string, key: string, lang: Lang, file: string) => {
    if (!(key in FRAMEWORKS)) fail(`${file}: unknown framework "${key}"`);
    const framework = key as Framework;
    switch (kind) {
      case 'supported':
        return words(range(framework), lang);
      case 'range':
        return range(framework);
      case 'tested':
        return tested(framework, lang);
      default:
        return fail(`${file}: unknown token "{{${kind}:${key}}}"`);
    }
  };

  return {
    frameworks: Object.keys(FRAMEWORKS) as Framework[],
    fill: (markdown, lang, file) =>
      markdown.replaceAll(
        /\{\{(\w+):(\w+)\}\}/g,
        (_, kind: string, key: string) => value(kind, key, lang, file)
      ),
    label: (slug) => {
      if (!(slug in FRAMEWORKS)) return undefined;
      const value = range(slug as Framework).trim();
      const from = /^>=([\d.]+)$/.exec(value);
      if (from?.[1] !== undefined) return `${trim(from[1])}+`;
      // Only `>=` and caret ranges exist; `words` fails on anything else.
      return words(value, 'en').replaceAll(' and ', ' / ');
    },
    readmeLine: (framework) =>
      `${FRAMEWORKS[framework].name} ${words(range(framework), 'en')} (tested on ${tested(framework, 'en')})`
  };
}
