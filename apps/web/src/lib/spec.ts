import type { Text } from '@/site';

/**
 * Facts about the protocol model, read from `packages/iwpc/spec/` and the CI
 * workflows at build time by `vite/spec.ts` (`import spec from
 * 'virtual:iwpc-spec'`). Nothing here is typed in by hand except the Japanese
 * wording in `src/docs/verification-ja.ts`.
 */
export type SpecConfig = {
  /** Path below `spec/`, e.g. `Iwpc.cfg`, `deep/IwpcDeepCalls.cfg`, `tree/TreeClose.cfg`. */
  file: string;
  /** The config's own first comment line. */
  about: Text;
  /** TLC's distinct-state count and depth, when the spec README records them. */
  states?: number;
  depth?: number;
};

/** Bounds of the model, by the name of the constant in the `.cfg` files. */
export type SpecBounds = {
  /** Child page loads (2 = one reload). */
  MaxEpoch: number;
  /** Parent page loads (2 = one reload). */
  MaxParentEpoch: number;
  MaxAttempts: number;
  MaxSends: number;
  /** Calls the parent makes over the run. */
  ParentCalls: number;
  /** Calls each child page makes. */
  ChildCalls: number;
  /** Session messages lost or delivered twice. */
  MaxFaults: number;
  /** Times a page goes into the back/forward cache. */
  MaxFreezes: number;
};

export type SpecProperty = {
  name: string;
  kind: 'invariant' | 'temporal';
  says: Text;
  harm: Text;
  /** The mutant the property must catch, as the spec README describes it. */
  mutant: Text;
};

/** A property of the window tree model (`spec/tree/WindowTree.tla`). */
export type TreeProperty = {
  name: string;
  kind: 'invariant' | 'temporal';
  says: Text;
  /** Its mutants: the switch, what it breaks, and the trace TLC finds. */
  mutants: { flag: string; what: Text; trace: Text }[];
};

/** Bounds of the tree model, by the name of the constant in its `.cfg` files. */
export type TreeBounds = {
  MaxReloads: number;
  MaxRequests: number;
  MaxDrops: number;
};

export type SpecData = {
  tlcVersion: string;
  properties: SpecProperty[];
  configs: SpecConfig[];
  deepConfigs: SpecConfig[];
  /** Mutant configs in `spec/mutants/`: file, property TLC must report, flags. */
  mutants: { file: string; expect: string; flags: string[] }[];
  ci: {
    /** The job, run on every pull request, with TLC and the conformance tests. */
    job: string;
    commands: string[];
    /** The scheduled workflow for the deep configs. */
    deepJob: string;
    deepCommands: string[];
  };
  /**
   * The largest value of each bound across the configurations checked on
   * every pull request, and across those plus the nightly `deep/` ones.
   */
  bounds: SpecBounds;
  deepBounds: SpecBounds;
  /** Figures of the browser load test (`browser/load.spec.ts`). */
  load: { concurrentCalls: number; reloads: number };
  /** How many obligations `src/core/README.md` puts on the shell (`peer.ts`). */
  shellObligations: number;
  /** The window tree model, `spec/tree/`. */
  tree: {
    properties: TreeProperty[];
    configs: SpecConfig[];
    deepConfigs: SpecConfig[];
    mutants: { file: string; expect: string; flags: string[] }[];
    bounds: TreeBounds;
    deepBounds: TreeBounds;
    /** How many obligations `src/core/tree/README.md` puts on its shell. */
    shellObligations: number;
  };
  /** How many request ids the code remembers per session, if the spec says. */
  requestMemory?: number;
};
