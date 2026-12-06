// @vitest-environment node
/**
 * Conformance of `src/core/tree` to `packages/iwpc/spec/tree/WindowTree.tla`,
 * on the real `treeStep`. The default run explores two configs and every
 * mutant (a few seconds); `pnpm test:model` (IWPC_MODEL=large) explores
 * every config; `pnpm test:model:deep` (IWPC_MODEL=deep) the deep configs.
 */
import { describe, expect, test } from 'vitest';

import { TREE_CONFIGS, TREE_DEEP_CONFIGS } from './configs';
import { explore } from './explorer';
import type { TreeReport } from './explorer';
import { TREE_MUTANTS } from './mutants';

const LARGE = process.env['IWPC_MODEL'] === 'large';
const DEEP = process.env['IWPC_MODEL'] === 'deep';
const SLOW = 600_000;

function violations(report: TreeReport): string[] {
  return [...report.violations].map(
    ([property, v]) => `${property}: ${v.detail}\n  ${v.trace.join('\n  ')}`
  );
}

describe.skipIf(DEEP)('the window tree code against WindowTree.tla', () => {
  for (const config of TREE_CONFIGS) {
    test.skipIf(!LARGE && !config.fast)(
      config.name,
      () => {
        const report = explore({ bounds: config.bounds });
        expect(violations(report)).toEqual([]);
        expect(report.complete).toBe(true);
        expect(report.modelStates).toBe(config.tlc.states);
        expect(report.depth + 1).toBe(config.tlc.depth);
      },
      SLOW
    );
  }
});

describe.skipIf(DEEP)('tree mutants are caught', () => {
  for (const mutant of TREE_MUTANTS) {
    test(`${mutant.name} breaks ${mutant.property}`, () => {
      const report = explore({
        bounds: mutant.bounds,
        ...mutant.options,
        check: [mutant.property]
      });
      expect([...report.violations.keys()]).toContain(mutant.property);
    });
  }
});

describe.skipIf(!DEEP)('deep tree configs', () => {
  for (const config of TREE_DEEP_CONFIGS) {
    test(
      config.name,
      () => {
        const report = explore({ bounds: config.bounds });
        expect(violations(report)).toEqual([]);
        expect(report.complete).toBe(true);
        expect(report.modelStates).toBe(config.tlc.states);
        expect(report.depth + 1).toBe(config.tlc.depth);
      },
      SLOW
    );
  }
});
