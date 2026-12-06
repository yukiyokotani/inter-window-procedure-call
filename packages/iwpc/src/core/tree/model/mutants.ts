/**
 * The mutants of `spec/tree/mutants/`, on the code: each removes the rule
 * its property depends on, as a wrapper around `treeStep` or (for what the
 * shell guarantees) an explorer option. Each must be caught by the
 * explorer at the bounds of its TLC mutant config.
 */
import { treeStep } from '../step';
import type { TreeEffect, TreeState, TreeStepResult } from '../types';
import type {
  TreeBounds,
  TreeExploreOptions,
  TreeProperty,
  TreeStep
} from './explorer';

export type TreeMutant = {
  readonly name: string;
  readonly property: TreeProperty;
  readonly bounds: TreeBounds;
  readonly options: Pick<TreeExploreOptions, 'step' | 'shell'>;
};

const BASE: TreeBounds = {
  hasB: false,
  bound: ['a', 'g'],
  policy: 'close',
  reloaders: ['r'],
  maxReloads: 0,
  enders: ['r', 'a', 'g'],
  maxRequests: 1,
  targets: ['a'],
  forcing: [false],
  calls: []
};

/** MutantTrustGoodbye: a bound child told nothing takes its parent's end for a reload. */
const trustGoodbye: TreeStep = (state, event) => {
  const parent = state.parent;
  if (
    event.type !== 'parentEnded' ||
    event.goodbye !== 'none' ||
    parent?.bound !== true
  ) {
    return treeStep(state, event);
  }
  const [next, effects] = treeStep(
    { ...state, parent: { ...parent, bound: false } },
    event
  );
  return [
    {
      ...next,
      parent: next.parent === null ? null : { ...next.parent, bound: true }
    },
    effects
  ];
};

/** MutantCloseUnbound: a close goes to every connected child, bound or not. */
const closeUnbound: TreeStep = (state, event) => {
  if (
    event.type !== 'received' ||
    event.from !== 'parent' ||
    event.message.op !== 'close'
  ) {
    return treeStep(state, event);
  }
  const children = Object.fromEntries(
    Object.entries(state.children).map(([c, link]) => [
      c,
      { ...link, bound: true }
    ])
  );
  const [next, effects] = treeStep(
    { ...state, children },
    { ...event, message: { ...event.message, forced: true } }
  );
  return [{ ...next, children: state.children }, effects];
};

/** MutantForcedEndsWithPage: a forced close ends with its target's page. */
const forcedEndsWithPage: TreeStep = (state, event) => {
  if (event.type !== 'childEnded' && event.type !== 'childLinked') {
    return treeStep(state, event);
  }
  const own = Object.fromEntries(
    Object.entries(state.own).map(([id, r]) => [
      id,
      r.target === event.child ? { ...r, forced: false } : r
    ])
  );
  return treeStep({ ...state, own }, event);
};

/** MutantKeepHeld: a child whose parent's page ended keeps its parts. */
const keepHeld: TreeStep = (state, event) => {
  if (event.type !== 'parentEnded') return treeStep(state, event);
  const [next, effects] = treeStep(state, event);
  return [
    { ...next, parts: state.parts },
    effects.filter(
      (e) =>
        !(e.type === 'send' && e.message.op === 'release') &&
        e.type !== 'cancelAsk'
    )
  ];
};

/** MutantTopDown: a window told to close closes at once, before its children. */
const topDown: TreeStep = (state, event) => {
  const [next, effects] = treeStep(state, event);
  const extra: TreeEffect[] = [];
  let report = next.closing.report;
  for (const [req, part] of Object.entries(next.parts)) {
    if (part.state === 'closing' && !report.includes(req)) {
      report = [...report, req];
      extra.push({ type: 'closeSelf', report: req });
    }
  }
  return [
    { ...next, closing: { ...next.closing, report } },
    [...effects, ...extra]
  ];
};

/** MutantPartialClose: after a refusal, those that said yes close anyway. */
const partialClose: TreeStep = (state, event) => {
  if (
    event.type === 'received' &&
    event.from === 'parent' &&
    event.message.op === 'release' &&
    state.parts[event.message.req]?.state === 'yes'
  ) {
    return treeStep(state, {
      ...event,
      message: { op: 'close', req: event.message.req, forced: false }
    });
  }
  return treeStep(state, event);
};

/** MutantGoneBlocks: a child that is gone does not count as yes. */
const goneBlocks: TreeStep = (state, event): TreeStepResult => {
  const [next, effects] = treeStep(state, event);
  const blocked = (req: string): boolean => {
    const part = next.parts[req];
    return (
      part !== undefined && part.asked.some((d) => part.answers[d] !== 'yes')
    );
  };
  const parts: Record<string, TreeState['parts'][string]> = { ...next.parts };
  const kept = effects.filter((e) => {
    if (
      e.type === 'send' &&
      e.to === 'parent' &&
      e.message.op === 'yes' &&
      blocked(e.message.req)
    ) {
      const part = parts[e.message.req];
      if (part !== undefined)
        parts[e.message.req] = { ...part, state: 'accepted' };
      return false;
    }
    return true;
  });
  return [{ ...next, parts }, kept];
};

/** MutantReleaseIgnored: a child reads its release but keeps its parent. */
const releaseIgnored: TreeStep = (state, event) => {
  if (
    event.type === 'received' &&
    event.from === 'parent' &&
    event.message.op === 'unlink'
  ) {
    return [state, []];
  }
  return treeStep(state, event);
};

/**
 * MutantReleaseForgotten: a page that released a child between the child's
 * pages takes the next page back.
 */
const releaseForgotten: TreeStep = (state, event) => {
  if (event.type === 'childLinked') {
    const link = state.children[event.child];
    if (link?.released === true) {
      const { released: _released, ...rest } = link;
      const children = { ...state.children, [event.child]: rest };
      return treeStep({ ...state, children }, event);
    }
  }
  return treeStep(state, event);
};

/**
 * MutantReleaseUnsaid: a page that released a child while its session was
 * down says nothing when the session is back.
 */
const releaseUnsaid: TreeStep = (state, event) => {
  if (
    event.type === 'childSession' &&
    event.up &&
    state.children[event.child]?.linked === false
  ) {
    const [next, effects] = treeStep(state, event);
    return [
      next,
      effects.filter(
        (e) =>
          !(
            e.type === 'send' &&
            e.to === 'child' &&
            e.child === event.child &&
            e.message.op === 'unlink'
          )
      )
    ];
  }
  return treeStep(state, event);
};

export const TREE_MUTANTS: readonly TreeMutant[] = [
  {
    name: 'MutantPartialClose',
    property: 'RefusalClosesNothing',
    bounds: BASE,
    options: { step: partialClose }
  },
  {
    name: 'MutantOpenWhileHeld',
    property: 'NoUnaskedClose',
    bounds: BASE,
    options: { shell: ['openWhileHeld'] }
  },
  {
    name: 'MutantCloseUnbound',
    property: 'ClosingSetOnly',
    bounds: { ...BASE, bound: ['a'], forcing: [true] },
    options: { step: closeUnbound }
  },
  {
    name: 'MutantTopDown',
    property: 'LeavesFirst',
    bounds: { ...BASE, forcing: [true] },
    options: { step: topDown }
  },
  {
    name: 'MutantTrustGoodbye',
    property: 'CascadeCloses',
    bounds: { ...BASE, maxReloads: 1, maxRequests: 0, forcing: [false, true] },
    options: { step: trustGoodbye }
  },
  {
    name: 'MutantDropCalls',
    property: 'CallsSettle',
    bounds: { ...BASE, forcing: [true], calls: ['a'] },
    options: { shell: ['dropCalls'] }
  },
  {
    name: 'MutantGoneBlocks',
    property: 'RequestCompletes',
    bounds: BASE,
    options: { step: goneBlocks }
  },
  {
    name: 'MutantKeepHeld',
    property: 'HeldReleased',
    bounds: { ...BASE, policy: 'keep', maxReloads: 1 },
    options: { step: keepHeld }
  },
  {
    name: 'MutantNoOrphanTimer',
    property: 'OrphanResolves',
    bounds: {
      ...BASE,
      policy: 'keep',
      maxReloads: 1,
      maxRequests: 0,
      forcing: [false, true]
    },
    options: { shell: ['noOrphanTimer'] }
  },
  {
    name: 'MutantForcedEndsWithPage',
    property: 'ForcedCloseCloses',
    bounds: { ...BASE, reloaders: ['a'], maxReloads: 1, forcing: [true] },
    options: { step: forcedEndsWithPage }
  },
  {
    name: 'MutantReleaseIgnored',
    property: 'ReleaseRespected',
    bounds: { ...BASE, maxReloads: 1, maxRequests: 0, releasers: ['a'] },
    options: { step: releaseIgnored }
  },
  {
    name: 'MutantReleaseForgotten',
    property: 'ReleaseReaches',
    bounds: {
      ...BASE,
      reloaders: ['a'],
      maxReloads: 1,
      enders: [],
      maxRequests: 0,
      releasers: ['a']
    },
    options: { step: releaseForgotten }
  },
  {
    name: 'MutantReleaseUnsaid',
    property: 'ReleaseReaches',
    bounds: {
      ...BASE,
      reloaders: [],
      maxReloads: 0,
      enders: [],
      maxRequests: 0,
      releasers: ['a'],
      maxDrops: 1
    },
    options: { step: releaseUnsaid }
  },
  {
    name: 'MutantReleaseCloses',
    property: 'ReleaseRespected',
    bounds: {
      ...BASE,
      reloaders: ['a'],
      maxReloads: 1,
      enders: [],
      maxRequests: 0,
      releasers: ['a']
    },
    options: { shell: ['releaseCloses'] }
  },
  {
    name: 'MutantDropIsEnd',
    property: 'NoCloseWhileReachable',
    bounds: { ...BASE, maxReloads: 1, maxRequests: 0, maxDrops: 1 },
    options: { shell: ['dropIsEnd'] }
  },
  {
    name: 'MutantNoGiveUp',
    property: 'EdgeConverges',
    bounds: { ...BASE, maxReloads: 1, maxRequests: 0, maxDrops: 1 },
    options: { shell: ['noGiveUp'] }
  }
];
