import type { Text } from '@/site';

/**
 * Facts about the protocol model, read from `packages/iwpc/spec/` and the CI
 * workflows at build time by `vite/spec.ts` (`import spec from
 * 'virtual:iwpc-spec'`). Nothing here is typed in by hand except the Japanese
 * wording in `src/docs/verification-ja.ts`.
 */
export type SpecConfig = {
  /** File name below `spec/`, e.g. `Iwpc.cfg` or `deep/IwpcDeepCalls.cfg`. */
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
  /** How many request ids the code remembers per session, if the spec says. */
  requestMemory?: number;
};
