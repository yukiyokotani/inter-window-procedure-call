import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Plugin } from 'vite';

import { CONFIGS_JA, PROPERTIES_JA } from '../src/docs/verification-ja';
import {
  TREE_MUTANTS_JA,
  TREE_PROPERTIES
} from '../src/docs/verification-tree';
import type {
  SpecBounds,
  SpecConfig,
  SpecData,
  SpecProperty,
  TreeBounds,
  TreeProperty
} from '../src/lib/spec';

const ID = 'virtual:iwpc-spec';

const fail = (message: string): never => {
  throw new Error(`iwpc:spec: ${message}`);
};

/** An issue reference in parentheses: "(#43)", "(#82 finding 23)". */
const ISSUE = / \(#\d+[^)]*\)/g;

/**
 * The rows of the Markdown table number `nth` (from 0) after `heading`, as
 * cell arrays.
 */
function table(readme: string, heading: string, nth = 0): string[][] {
  const start = readme.indexOf(`\n${heading}\n`);
  if (start < 0) fail(`spec/README.md has no "${heading}" section`);
  const rows = [];
  let seen = false;
  let skip = nth;
  let inside = false;
  for (const line of readme.slice(start).split('\n').slice(2)) {
    if (skip > 0) {
      // Pass over the tables before the one asked for.
      if (line.startsWith('|')) inside = true;
      else if (inside) {
        inside = false;
        skip--;
      }
      continue;
    }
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
              .replace(/^(?:Deep|Larger bounds \(nightly\)): /, '')
              // "(T13)" is a rule number of the design document.
              .replace(/ \(T\d+\)/g, '')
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
  const rowsByFile = (heading: string, prefix = '') =>
    new Map(
      table(readme, heading).map((row) => [
        // "`deep/TreeDeepDrops.cfg` (nightly)" names deep/TreeDeepDrops.cfg.
        prefix + (/`([^`]+)`/.exec(row[0] ?? '')?.[1] ?? row[0] ?? ''),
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
  const TREE = '## The window tree (`tree/WindowTree.tla`)';
  const treeRows = rowsByFile(TREE, 'tree/');
  const treeConfig = config(treeRows, 10, 11);
  const treeConfigs = ordered('tree', treeRows).map(treeConfig);
  const treeDeepConfigs = ordered('tree/deep', treeRows).map(treeConfig);
  for (const c of [...treeConfigs, ...treeDeepConfigs]) {
    if (c.states === undefined) {
      fail(`spec/README.md records no state count for ${c.file}`);
    }
  }
  for (const path of Object.keys(CONFIGS_JA)) {
    if (
      ![...configs, ...deepConfigs, ...treeConfigs, ...treeDeepConfigs].some(
        (c) => c.file === path
      )
    ) {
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

  // The tree model: one README row per mutant, grouped by property.
  const treeProperties: TreeProperty[] = [];
  for (const row of table(readme, TREE, 1)) {
    const name = row[0] ?? '';
    const mutant = /^`(Mutant\w+)`: (.*)$/.exec(row[2] ?? '');
    const wording = TREE_PROPERTIES[name];
    if (mutant === null) return fail(`tree property ${name}: no mutant`);
    if (wording === undefined) {
      return fail(`${name} has no entry in TREE_PROPERTIES`);
    }
    const flag = mutant[1] ?? '';
    const ja = TREE_MUTANTS_JA[flag];
    if (ja === undefined) {
      return fail(`${flag} has no entry in TREE_MUTANTS_JA`);
    }
    const sentence = (cell: string) =>
      cell.replace(/^./, (c) => c.toUpperCase()).replace(/\.?$/, '.');
    let property = treeProperties.find((p) => p.name === name);
    if (property === undefined) {
      property = {
        name,
        kind: row[1] === 'invariant' ? 'invariant' : 'temporal',
        says: wording,
        mutants: []
      };
      treeProperties.push(property);
    }
    property.mutants.push({
      flag,
      what: { en: sentence(mutant[2] ?? ''), ja: ja.what },
      trace: { en: sentence(row[3] ?? ''), ja: ja.trace }
    });
  }
  for (const name of Object.keys(TREE_PROPERTIES)) {
    if (!treeProperties.some((property) => property.name === name)) {
      fail(`TREE_PROPERTIES has ${name}, which spec/README.md does not list`);
    }
  }
  const treeFlags = treeProperties.flatMap((p) => p.mutants.map((m) => m.flag));
  for (const flag of Object.keys(TREE_MUTANTS_JA)) {
    if (!treeFlags.includes(flag)) {
      fail(`TREE_MUTANTS_JA has ${flag}, which spec/README.md does not list`);
    }
  }
  const treeMutants = cfgs('tree/mutants').map((path) => {
    const cfg = file(path);
    const expect = /^\\\* expect: *(\w+)/m.exec(cfg)?.[1];
    if (expect === undefined) return fail(`${path} has no expect line`);
    if (!treeProperties.some((property) => property.name === expect)) {
      return fail(`${path} expects ${expect}, which is not a listed property`);
    }
    const flags = [...cfg.matchAll(/^ +(Mutant\w+) = TRUE$/gm)].map(
      (match) => match[1] ?? ''
    );
    for (const flag of flags) {
      if (!treeFlags.includes(flag)) {
        fail(`${path} turns on ${flag}, which spec/README.md does not list`);
      }
    }
    return { file: path, expect, flags };
  });
  const treeLargest = (paths: string[]): TreeBounds => {
    const max = (name: keyof TreeBounds) =>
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
      MaxReloads: max('MaxReloads'),
      MaxRequests: max('MaxRequests'),
      MaxDrops: max('MaxDrops')
    };
  };
  const treeCore = readFileSync(
    join(root, 'packages/iwpc/src/core/tree/README.md'),
    'utf8'
  );
  const treeObligations = [
    ...(
      /## What the shell must guarantee\n([\s\S]*?)\n##/.exec(treeCore)?.[1] ??
      ''
    ).matchAll(/^\d+\. \*\*/gm)
  ].length;
  if (treeObligations === 0) fail('core/tree/README.md lists no obligations');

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
    tree: {
      properties: treeProperties,
      configs: treeConfigs,
      deepConfigs: treeDeepConfigs,
      mutants: treeMutants,
      bounds: treeLargest(cfgs('tree')),
      deepBounds: treeLargest([...cfgs('tree'), ...cfgs('tree/deep')]),
      shellObligations: treeObligations
    },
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
