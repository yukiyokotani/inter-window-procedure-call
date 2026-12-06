import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Plugin } from 'vite';

import { CONFIGS_JA, PROPERTIES_JA } from '../src/docs/verification-ja';
import type {
  SpecBounds,
  SpecConfig,
  SpecData,
  SpecProperty
} from '../src/lib/spec';

const ID = 'virtual:iwpc-spec';

const fail = (message: string): never => {
  throw new Error(`iwpc:spec: ${message}`);
};

/** An issue reference in parentheses: "(#43)", "(#82 finding 23)". */
const ISSUE = / \(#\d+[^)]*\)/g;

/** The rows of the first Markdown table after `heading`, as cell arrays. */
function table(readme: string, heading: string): string[][] {
  const start = readme.indexOf(`\n${heading}\n`);
  if (start < 0) fail(`spec/README.md has no "${heading}" section`);
  const rows = [];
  let seen = false;
  for (const line of readme.slice(start).split('\n').slice(2)) {
    if (line.startsWith('|')) {
      seen = true;
      rows.push(
        line
          .slice(1, -1)
          .split('|')
          // Issue references such as "(#43)" mean nothing to a reader of the
          // site, which shows these cells as they are.
          .map((cell) => cell.trim().replace(ISSUE, ''))
      );
    } else if (seen) break;
  }
  // Drop the header and the separator.
  return rows.slice(2);
}

const number = (cell: string | undefined) =>
  cell !== undefined && /^[\d,]+$/.test(cell)
    ? Number(cell.replaceAll(',', ''))
    : undefined;

const section = (cfg: string, name: string) =>
  (new RegExp(`^${name}\\n((?: +\\S.*\\n?)+)`, 'm').exec(cfg)?.[1] ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function read(root: string): SpecData {
  const spec = join(root, 'packages/iwpc/spec');
  const file = (path: string) => readFileSync(join(spec, path), 'utf8');
  const cfgs = (dir: string) =>
    readdirSync(join(spec, dir))
      .filter((name) => name.endsWith('.cfg'))
      .sort()
      .map((name) => (dir === '' ? name : `${dir}/${name}`));
  const readme = file('README.md');

  const config =
    (counts: Map<string, string[]>, states: number, depth: number) =>
    (path: string): SpecConfig => {
      // The comment block at the top of the file, as one sentence.
      const lines = [];
      for (const line of file(path).split('\n')) {
        if (!line.startsWith('\\*')) break;
        lines.push(line.replace(/^\\\* ?/, ''));
      }
      const about =
        lines.length === 0
          ? undefined
          : lines
              .join(' ')
              .replace(/^Deep: /, '')
              .replace(ISSUE, '');
      const ja = CONFIGS_JA[path];
      if (about === undefined) return fail(`${path} has no comment line`);
      if (ja === undefined) {
        return fail(`${path} has no entry in CONFIGS_JA (verification-ja.ts)`);
      }
      const row = counts.get(path);
      return {
        file: path,
        about: { en: about.replace(/^./, (c) => c.toUpperCase()), ja },
        states: number(row?.[states]),
        depth: number(row?.[depth])
      };
    };
  const rowsByFile = (heading: string) =>
    new Map(
      table(readme, heading).map((row) => [
        (row[0] ?? '').replaceAll('`', ''),
        row
      ])
    );

  const main = file('Iwpc.cfg');
  const temporal = new Set(section(main, 'PROPERTIES'));
  const invariants = new Set(section(main, 'INVARIANTS'));
  const properties = table(readme, '## Properties').map((row): SpecProperty => {
    const name =
      /\*\*(\w+)\*\*/.exec(row[0] ?? '')?.[1] ?? fail('property name');
    const ja = PROPERTIES_JA[name];
    if (ja === undefined) {
      return fail(`${name} has no entry in PROPERTIES_JA (verification-ja.ts)`);
    }
    if (!temporal.has(name) && !invariants.has(name)) {
      return fail(`${name} is not checked by Iwpc.cfg`);
    }
    return {
      name,
      kind: temporal.has(name) ? 'temporal' : 'invariant',
      says: { en: row[1] ?? '', ja: ja.says },
      harm: { en: row[2] ?? '', ja: ja.harm },
      mutant: { en: row[3] ?? '', ja: ja.mutant }
    };
  });
  for (const name of Object.keys(PROPERTIES_JA)) {
    if (!properties.some((property) => property.name === name)) {
      fail(`PROPERTIES_JA has ${name}, which spec/README.md no longer lists`);
    }
  }

  // In the README's order (by concern), with any config it omits at the end.
  const ordered = (dir: string, rows: Map<string, string[]>) => {
    const order = [...rows.keys()];
    const rank = (path: string) =>
      order.includes(path) ? order.indexOf(path) : order.length;
    return cfgs(dir).sort((a, b) => rank(a) - rank(b));
  };
  const bounds = rowsByFile('## Bounds');
  const deepBounds = rowsByFile('### Deep configs (`./check.sh --deep`)');
  const configs = ordered('', bounds).map(config(bounds, 11, 12));
  const deepConfigs = ordered('deep', deepBounds).map(
    config(deepBounds, 10, 11)
  );
  for (const path of Object.keys(CONFIGS_JA)) {
    if (![...configs, ...deepConfigs].some((c) => c.file === path)) {
      fail(`CONFIGS_JA has ${path}, which is not in packages/iwpc/spec`);
    }
  }

  const largest = (paths: string[]): SpecBounds => {
    const max = (name: keyof SpecBounds) =>
      Math.max(
        ...paths.map((path) => {
          const value = new RegExp(`^ +${name} = (\\d+)$`, 'm').exec(
            file(path)
          )?.[1];
          return value === undefined
            ? fail(`${path} does not set ${name}`)
            : Number(value);
        })
      );
    return {
      MaxEpoch: max('MaxEpoch'),
      MaxParentEpoch: max('MaxParentEpoch'),
      MaxAttempts: max('MaxAttempts'),
      MaxSends: max('MaxSends'),
      ParentCalls: max('ParentCalls'),
      ChildCalls: max('ChildCalls'),
      MaxFaults: max('MaxFaults'),
      MaxFreezes: max('MaxFreezes')
    };
  };

  // The figures the pages quote from the browser load test.
  const loadTest = readFileSync(
    join(root, 'packages/iwpc/browser/load.spec.ts'),
    'utf8'
  );
  const concurrentCalls = number(
    /test\('([\d,]+) concurrent calls all resolve'/.exec(loadTest)?.[1]
  );
  const reloads = number(
    /for \(let i = 0; i < (\d+); i\+\+\) \{\n +await child\.reload\(\);/.exec(
      loadTest
    )?.[1]
  );
  if (concurrentCalls === undefined || reloads === undefined) {
    return fail(
      'browser/load.spec.ts no longer has the figures the site quotes'
    );
  }

  const mutants = cfgs('mutants').map((path) => {
    const cfg = file(path);
    const expect = /^\\\* expect: *(\w+)/m.exec(cfg)?.[1];
    if (expect === undefined) return fail(`${path} has no expect line`);
    if (!properties.some((property) => property.name === expect)) {
      return fail(`${path} expects ${expect}, which is not a listed property`);
    }
    const flags = [...cfg.matchAll(/^ +(Mutant\w+) = TRUE$/gm)].map(
      (match) => match[1] ?? ''
    );
    return { file: path, expect, flags };
  });

  const workflow = (name: string) =>
    readFileSync(join(root, '.github/workflows', name), 'utf8');
  /** The `run:` commands of a job that mention the model. */
  const commands = (yaml: string) =>
    [...yaml.matchAll(/^ +run: (.*(?:check\.sh|test:model).*)$/gm)].map(
      (match) => match[1] ?? ''
    );
  const ci = workflow('ci.yml');
  const deep = workflow('model-deep.yml');
  const job = /name: (Protocol model[^\n]*)/.exec(ci)?.[1];
  const deepJob = /^name: (.*)$/m.exec(deep)?.[1];
  if (job === undefined || deepJob === undefined) {
    return fail('the protocol model jobs were not found in .github/workflows');
  }
  if (!/^on:\n(?: .*\n)*? {2}pull_request:/m.test(ci)) {
    return fail('ci.yml no longer runs on pull requests; update the page');
  }

  const core = readFileSync(
    join(root, 'packages/iwpc/src/core/README.md'),
    'utf8'
  );
  const shellObligations = table(core, '### Where `peer.ts` keeps them').length;
  if (shellObligations === 0) fail('core/README.md lists no obligations');

  return {
    tlcVersion:
      /^TLA_VERSION="v?([\d.]+)"/m.exec(file('check.sh'))?.[1] ??
      fail('check.sh has no TLA_VERSION'),
    properties,
    configs,
    deepConfigs,
    mutants,
    ci: {
      job,
      commands: commands(ci),
      deepJob,
      deepCommands: commands(deep)
    },
    bounds: largest(cfgs('')),
    deepBounds: largest([...cfgs(''), ...cfgs('deep')]),
    load: { concurrentCalls, reloads },
    shellObligations,
    requestMemory: number(
      /remembers the last ([\d,]+) ids \(`REQUEST_MEMORY`\)/.exec(readme)?.[1]
    )
  };
}

/**
 * `import spec from 'virtual:iwpc-spec'`: the protocol model's properties,
 * configurations, state counts and mutants, read from `packages/iwpc/spec/`
 * when the site is built. The page cannot drift from the repository: a
 * property or config without Japanese wording, or wording for one that is
 * gone, fails the build.
 */
export function spec(repository: string): Plugin {
  return {
    name: 'iwpc:spec',
    resolveId: (id) => (id === ID ? `\0${ID}` : null),
    load(id) {
      if (id !== `\0${ID}`) return null;
      this.addWatchFile(join(repository, 'packages/iwpc/spec/README.md'));
      return `export default ${JSON.stringify(read(repository))};`;
    }
  };
}
