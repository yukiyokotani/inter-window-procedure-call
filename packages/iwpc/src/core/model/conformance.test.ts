// @vitest-environment node
/**
 * Conformance of `src/core` to `packages/iwpc/spec/Iwpc.tla`, on the real
 * `step`. The default run explores two of the spec's configs and the code
 * mutants at their smallest bounds (a few seconds); `pnpm test:model`
 * (IWPC_MODEL=large) explores every config and runs the mutants at the
 * spec's mutant bounds. `pnpm test:model:deep` (IWPC_MODEL=deep) explores
 * the `spec/deep/` configs (minutes; nightly in CI).
 */
import { describe, expect, test } from 'vitest';

import { explore } from './explorer';
import type { Bounds, Report } from './explorer';
import { MUTANTS, mutantRun } from './mutants';

const LARGE = process.env['IWPC_MODEL'] === 'large';
const DEEP = process.env['IWPC_MODEL'] === 'deep';
const SLOW = 600_000;

const BASE: Bounds = {
  maxEpoch: 2,
  maxAttempts: 2,
  maxSends: 2,
  parentCalls: 1,
  childCalls: 0,
  maxFaults: 0,
  heartbeat: false
};

/** The spec's configs with TLC's distinct-state count and depth (TLC counts the initial state as depth 1). */
const CONFIGS: readonly {
  name: string;
  bounds: Bounds;
  tlc: { states: number; depth: number };
  fast: boolean;
}[] = [
  {
    name: 'Iwpc.cfg',
    bounds: BASE,
    tlc: { states: 281_866, depth: 31 },
    fast: false
  },
  {
    name: 'IwpcChildCalls.cfg',
    bounds: { ...BASE, maxSends: 1, parentCalls: 0, childCalls: 1 },
    tlc: { states: 24_392, depth: 28 },
    fast: false
  },
  {
    name: 'IwpcCalls.cfg',
    bounds: { ...BASE, maxAttempts: 1, maxSends: 1, childCalls: 1 },
    tlc: { states: 594_946, depth: 30 },
    fast: false
  },
  {
    name: 'IwpcHeartbeat.cfg',
    bounds: { ...BASE, maxSends: 1, heartbeat: true },
    tlc: { states: 439_403, depth: 32 },
    fast: false
  },
  {
    name: 'IwpcHeartbeatParent.cfg',
    bounds: { ...BASE, maxSends: 1, heartbeat: 'parent' },
    tlc: { states: 85_660, depth: 31 },
    fast: false
  },
  {
    name: 'IwpcHeartbeatChild.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      heartbeat: 'child'
    },
    tlc: { states: 4_532, depth: 19 },
    fast: false
  },
  {
    name: 'IwpcFaults.cfg',
    bounds: { ...BASE, maxSends: 1, maxFaults: 1 },
    tlc: { states: 53_713, depth: 23 },
    fast: false
  },
  {
    name: 'IwpcFaultsChild.cfg',
    bounds: {
      ...BASE,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      maxFaults: 1
    },
    tlc: { states: 131_818, depth: 29 },
    fast: true
  },
  {
    name: 'IwpcParentReload.cfg',
    bounds: { ...BASE, maxEpoch: 1, maxParentEpoch: 2 },
    tlc: { states: 19_812, depth: 27 },
    fast: true
  },
  {
    name: 'IwpcParentReloadHeartbeat.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxParentEpoch: 2,
      maxSends: 1,
      heartbeat: true
    },
    tlc: { states: 29_362, depth: 25 },
    fast: true
  },
  {
    name: 'IwpcBfcache.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxAttempts: 3,
      maxSends: 1,
      maxFreezes: 2
    },
    tlc: { states: 161_327, depth: 26 },
    fast: false
  },
  {
    name: 'IwpcBfcacheChild.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxAttempts: 3,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      maxFreezes: 2
    },
    tlc: { states: 200_805, depth: 26 },
    fast: false
  },
  {
    name: 'IwpcCombined.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxSends: 1,
      maxFaults: 1,
      maxFreezes: 1,
      heartbeat: true
    },
    tlc: { states: 119_106, depth: 22 },
    fast: false
  },
  {
    name: 'IwpcPinned.cfg',
    bounds: { ...BASE, maxSends: 1, maxFreezes: 1, pin: true },
    tlc: { states: 43_764, depth: 23 },
    fast: true
  }
];

/** `spec/deep/`: larger bounds, TLC's counts (`check.sh --deep`). */
const DEEP_CONFIGS: readonly {
  name: string;
  bounds: Bounds;
  tlc: { states: number; depth: number };
  /**
   * The explorer keeps every world in memory (about 4 KB each): configs much
   * past two and a half million states are TLC-only. DeepHeartbeatChild
   * (2.4 M) fits a 12 GB heap; DeepBfcache ran out of it at 2.9 M.
   */
  explorer: boolean;
}[] = [
  {
    name: 'deep/IwpcDeepEpochs.cfg',
    bounds: { ...BASE, maxEpoch: 3, maxSends: 1 },
    tlc: { states: 165_828, depth: 29 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepCalls.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxAttempts: 1,
      maxSends: 1,
      parentCalls: 2,
      childCalls: 1,
      maxFaults: 1
    },
    tlc: { states: 4_902_441, depth: 27 },
    explorer: false
  },
  {
    name: 'deep/IwpcDeepParentReload.cfg',
    bounds: { ...BASE, maxEpoch: 1, maxParentEpoch: 2, childCalls: 1 },
    tlc: { states: 1_404_491, depth: 33 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepParentReloadFaults.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxParentEpoch: 2,
      parentCalls: 0,
      maxFaults: 1
    },
    tlc: { states: 2_523, depth: 18 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepHeartbeatChild.cfg',
    bounds: {
      ...BASE,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      heartbeat: true
    },
    tlc: { states: 2_391_621, depth: 37 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepChildCalls.cfg',
    bounds: { ...BASE, parentCalls: 0, childCalls: 1 },
    tlc: { states: 875_593, depth: 37 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepFaults.cfg',
    bounds: { ...BASE, maxFaults: 1 },
    tlc: { states: 1_411_831, depth: 32 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepHeartbeatChildOnly.cfg',
    bounds: {
      ...BASE,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      heartbeat: 'child'
    },
    tlc: { states: 1_221_442, depth: 36 },
    explorer: true
  },
  {
    name: 'deep/IwpcDeepBfcache.cfg',
    bounds: {
      ...BASE,
      maxEpoch: 1,
      maxAttempts: 3,
      maxSends: 1,
      childCalls: 1,
      maxFreezes: 2
    },
    tlc: { states: 11_202_094, depth: 32 },
    explorer: false
  }
];

function violations(report: Report): string[] {
  return [...report.violations].map(
    ([property, v]) => `${property}: ${v.detail}\n  ${v.trace.join('\n  ')}`
  );
}

function log(name: string, report: Report): void {
  if (!LARGE) return;
  console.log(
    `${name}: ${report.modelStates} model states (${report.states} worlds, ${report.statesWithoutHandlerCounter} without the handler counter), ${report.edges} edges, depth ${report.depth + 1}, ${report.seconds.toFixed(1)} s`
  );
}

describe('explorer on the spec configs', () => {
  for (const config of CONFIGS) {
    test.runIf(LARGE || config.fast)(
      config.name,
      () => {
        const report = explore({ bounds: config.bounds });
        log(config.name, report);
        expect(violations(report)).toEqual([]);
        expect(report.complete).toBe(true);
        // The refinement mapping onto the model's variables hits exactly
        // TLC's states; the code's extra worlds differ only in the
        // handler-ref counter, which no model variable holds.
        expect(report.modelStates).toBe(config.tlc.states);
        expect(report.statesWithoutHandlerCounter).toBe(report.modelStates);
        expect(report.depth + 1).toBe(config.tlc.depth);
      },
      SLOW
    );
  }

  test.runIf(LARGE)(
    'heartbeat timeout only when the peer is away = the model before spurious timeouts',
    () => {
      // TLC's counts for IwpcHeartbeat / IwpcHeartbeatChild with
      // `HeartbeatTimeout(r)` guarded by `PeerAway(r)`, as it was before
      // "spec: let the heartbeat timeout fire spuriously while connected"
      // (recounted for R18, R19 and R20).
      for (const [name, states] of [
        ['IwpcHeartbeat.cfg', 148_697],
        ['IwpcHeartbeatChild.cfg', 3_938]
      ] as const) {
        const config = CONFIGS.find((c) => c.name === name);
        if (config === undefined) throw new Error(name);
        const report = explore({
          bounds: config.bounds,
          heartbeatTimeout: 'lost'
        });
        log(`${name} (lost only)`, report);
        expect(violations(report)).toEqual([]);
        expect(report.modelStates).toBe(states);
      }
    },
    SLOW
  );
});

describe('explorer on the deep configs', () => {
  for (const config of DEEP_CONFIGS) {
    test.runIf(DEEP && config.explorer)(
      `deep ${config.name}`,
      () => {
        const report = explore({ bounds: config.bounds });
        console.log(
          `${config.name}: ${report.modelStates} model states, depth ${report.depth + 1}, ${report.seconds.toFixed(1)} s`
        );
        expect(violations(report)).toEqual([]);
        expect(report.complete).toBe(true);
        expect(report.modelStates).toBe(config.tlc.states);
        expect(report.statesWithoutHandlerCounter).toBe(report.modelStates);
        expect(report.depth + 1).toBe(config.tlc.depth);
      },
      3_600_000
    );
  }
});

describe('explorer with the $/ping exchange on the wire (a refinement)', () => {
  const HB: Bounds = {
    maxEpoch: 1,
    maxAttempts: 1,
    maxSends: 1,
    parentCalls: 1,
    childCalls: 0,
    maxFaults: 0,
    heartbeat: true
  };
  const runs: readonly {
    name: string;
    bounds: Bounds;
    pings: number;
    fast: boolean;
  }[] = [
    {
      name: 'one page, one call, one ping per session',
      bounds: HB,
      pings: 1,
      fast: true
    },
    {
      name: 'reload',
      bounds: { ...HB, maxEpoch: 2, parentCalls: 0 },
      pings: 1,
      fast: true
    },
    {
      name: 'reconnect',
      bounds: { ...HB, maxAttempts: 2, parentCalls: 0 },
      pings: 1,
      fast: true
    },
    {
      name: 'one fault',
      bounds: { ...HB, maxFaults: 1 },
      pings: 1,
      fast: false
    },
    { name: 'two pings per session', bounds: HB, pings: 2, fast: false }
  ];
  for (const run of runs) {
    test.runIf(LARGE || run.fast)(
      run.name,
      () => {
        const report = explore({ bounds: run.bounds, pings: run.pings });
        log(`pings: ${run.name}`, report);
        expect(violations(report)).toEqual([]);
        expect(report.complete).toBe(true);
      },
      SLOW
    );
  }
});

describe('code mutants are caught', () => {
  for (const mutant of MUTANTS) {
    test(`${mutant.name} -> ${mutant.property} (small bounds)`, () => {
      const report = explore(mutantRun(mutant, mutant.smallBounds));
      expect([...report.violations.keys()]).toContain(mutant.property);
    });
    test.runIf(LARGE)(
      `${mutant.name} -> ${mutant.property} (the spec's mutant bounds)`,
      () => {
        const calls = CONFIGS.find((c) => c.name === 'IwpcCalls.cfg');
        if (calls === undefined) throw new Error('IwpcCalls.cfg');
        const report = explore(
          mutantRun(mutant, mutant.bounds ?? calls.bounds)
        );
        log(`mutant ${mutant.name}`, report);
        expect([...report.violations.keys()]).toContain(mutant.property);
      },
      SLOW
    );
  }
});
