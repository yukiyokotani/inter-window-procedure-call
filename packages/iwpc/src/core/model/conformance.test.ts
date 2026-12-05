// @vitest-environment node
/**
 * Conformance of `src/core` to `packages/iwpc/spec/Iwpc.tla`, on the real
 * `step`. The default run explores two of the spec's configs and the code
 * mutants at their smallest bounds (a few seconds); `pnpm test:model`
 * (IWPC_MODEL=large) explores every config and runs the mutants at the
 * spec's mutant bounds.
 */
import { describe, expect, test } from 'vitest';

import { explore } from './explorer';
import type { Bounds, Report } from './explorer';
import { MUTANTS, mutantRun } from './mutants';

const LARGE = process.env['IWPC_MODEL'] === 'large';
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
    tlc: { states: 134_844, depth: 29 },
    fast: false
  },
  {
    name: 'IwpcChildCalls.cfg',
    bounds: { ...BASE, parentCalls: 0, childCalls: 1 },
    tlc: { states: 271_533, depth: 33 },
    fast: false
  },
  {
    name: 'IwpcCalls.cfg',
    bounds: { ...BASE, maxAttempts: 1, maxSends: 1, childCalls: 1 },
    tlc: { states: 327_526, depth: 28 },
    fast: false
  },
  {
    name: 'IwpcHeartbeat.cfg',
    bounds: { ...BASE, maxSends: 1, heartbeat: true },
    tlc: { states: 39_195, depth: 25 },
    fast: true
  },
  {
    name: 'IwpcHeartbeatChild.cfg',
    bounds: {
      ...BASE,
      maxSends: 1,
      parentCalls: 0,
      childCalls: 1,
      heartbeat: true
    },
    tlc: { states: 143_597, depth: 29 },
    fast: false
  },
  {
    name: 'IwpcFaults.cfg',
    bounds: { ...BASE, maxFaults: 1 },
    tlc: { states: 300_452, depth: 30 },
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
    tlc: { states: 31_095, depth: 27 },
    fast: true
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
      // TLC's counts for IwpcHeartbeat / IwpcHeartbeatChild before commit
      // "spec: let the heartbeat timeout fire spuriously while connected".
      for (const [name, states] of [
        ['IwpcHeartbeat.cfg', 31_563],
        ['IwpcHeartbeatChild.cfg', 39_993]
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
      `${mutant.name} -> ${mutant.property} (IwpcCalls.cfg bounds)`,
      () => {
        const calls = CONFIGS.find((c) => c.name === 'IwpcCalls.cfg');
        if (calls === undefined) throw new Error('IwpcCalls.cfg');
        const report = explore(mutantRun(mutant, calls.bounds));
        log(`mutant ${mutant.name}`, report);
        expect([...report.violations.keys()]).toContain(mutant.property);
      },
      SLOW
    );
  }
});
