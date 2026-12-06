import type { TreeBounds } from './explorer';

const BASE: TreeBounds = {
  hasB: false,
  bound: ['a', 'g'],
  policy: 'close',
  reloaders: ['r'],
  maxReloads: 1,
  enders: ['r', 'a', 'g'],
  maxRequests: 1,
  targets: ['a'],
  forcing: [false, true],
  calls: ['a']
};

/**
 * The configs of `spec/tree/` with TLC's distinct-state count and depth
 * (TLC counts the initial state as depth 1; depths from a one-worker run,
 * as TLC with several workers can report one more).
 */
export const TREE_CONFIGS: readonly {
  readonly name: string;
  readonly bounds: TreeBounds;
  readonly tlc: { readonly states: number; readonly depth: number };
  readonly fast: boolean;
}[] = [
  {
    name: 'TreeClose.cfg',
    bounds: BASE,
    tlc: { states: 22_760, depth: 20 },
    fast: true
  },
  {
    name: 'TreeKeep.cfg',
    bounds: { ...BASE, policy: 'keep' },
    tlc: { states: 35_230, depth: 22 },
    fast: false
  },
  {
    name: 'TreeSiblings.cfg',
    bounds: {
      ...BASE,
      hasB: true,
      enders: ['r', 'g'],
      forcing: [false],
      calls: ['b']
    },
    tlc: { states: 46_933, depth: 22 },
    fast: false
  },
  {
    name: 'TreeUnbound.cfg',
    bounds: { ...BASE, bound: ['a'], calls: ['g'] },
    tlc: { states: 6_438, depth: 16 },
    fast: true
  },
  {
    name: 'TreeChildReload.cfg',
    bounds: { ...BASE, reloaders: ['a'], calls: ['g'] },
    tlc: { states: 28_061, depth: 21 },
    fast: false
  },
  {
    name: 'TreeKeepChildReload.cfg',
    bounds: { ...BASE, policy: 'keep', reloaders: ['a'], calls: ['g'] },
    tlc: { states: 46_268, depth: 23 },
    fast: false
  },
  {
    name: 'TreeTwoRequests.cfg',
    bounds: {
      ...BASE,
      maxReloads: 0,
      enders: ['r', 'g'],
      maxRequests: 2,
      targets: ['a', 'g'],
      forcing: [false],
      calls: []
    },
    tlc: { states: 54_399, depth: 25 },
    fast: false
  },
  {
    name: 'TreeRelease.cfg',
    bounds: { ...BASE, releasers: ['a'] },
    tlc: { states: 117_612, depth: 23 },
    fast: false
  },
  {
    name: 'TreeReleaseReload.cfg',
    bounds: { ...BASE, releasers: ['a'], reloaders: ['a'] },
    tlc: { states: 165_459, depth: 24 },
    fast: false
  },
  {
    name: 'TreeReleaseLeaf.cfg',
    bounds: { ...BASE, releasers: ['g'], forcing: [false], calls: [] },
    tlc: { states: 57_181, depth: 21 },
    fast: false
  },
  {
    name: 'TreeDrops.cfg',
    bounds: { ...BASE, maxDrops: 1, forcing: [false], calls: [] },
    tlc: { states: 107_964, depth: 22 },
    fast: false
  },
  {
    name: 'TreeDropsForced.cfg',
    bounds: { ...BASE, maxDrops: 1, forcing: [true], calls: [] },
    tlc: { states: 20_417, depth: 17 },
    fast: true
  },
  {
    name: 'TreeDropsUnbound.cfg',
    bounds: { ...BASE, bound: ['g'], maxDrops: 1, calls: [] },
    tlc: { states: 126_027, depth: 22 },
    fast: false
  },
  {
    name: 'TreeDropsKeep.cfg',
    bounds: {
      ...BASE,
      policy: 'keep',
      maxDrops: 1,
      forcing: [false],
      calls: []
    },
    tlc: { states: 165_155, depth: 24 },
    fast: false
  },
  {
    name: 'TreeReleaseDrops.cfg',
    bounds: {
      ...BASE,
      releasers: ['a'],
      maxDrops: 1,
      forcing: [true],
      calls: []
    },
    tlc: { states: 81_716, depth: 20 },
    fast: false
  }
];

/** `spec/tree/deep/`, with TLC's distinct-state count and depth. */
export const TREE_DEEP_CONFIGS: readonly {
  readonly name: string;
  readonly bounds: TreeBounds;
  readonly tlc: { readonly states: number; readonly depth: number };
}[] = [
  {
    name: 'TreeDeepReloads.cfg',
    bounds: {
      ...BASE,
      policy: 'keep',
      reloaders: ['r', 'a'],
      maxReloads: 2,
      calls: ['a', 'g']
    },
    tlc: { states: 925_324, depth: 29 }
  },
  {
    name: 'TreeDeepRequests.cfg',
    bounds: {
      ...BASE,
      policy: 'keep',
      maxRequests: 2,
      targets: ['a', 'g'],
      forcing: [false],
      calls: []
    },
    tlc: { states: 846_818, depth: 30 }
  },
  {
    name: 'TreeDeepDrops.cfg',
    bounds: { ...BASE, maxDrops: 1, forcing: [false] },
    tlc: { states: 222_284, depth: 23 }
  },
  {
    name: 'TreeDeepDropsUnbound.cfg',
    bounds: { ...BASE, bound: ['g'], maxDrops: 1 },
    tlc: { states: 259_034, depth: 23 }
  },
  {
    name: 'TreeDeepDropsKeep.cfg',
    bounds: { ...BASE, policy: 'keep', maxDrops: 1 },
    tlc: { states: 394_728, depth: 25 }
  }
];
