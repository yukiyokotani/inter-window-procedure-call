/**
 * Exhaustive exploration of the window-tree code against
 * `packages/iwpc/spec/tree/WindowTree.tla`.
 *
 * The real `treeStep` runs in every window of the model's tree (r, a, b,
 * g), composed with an environment that offers exactly the model's
 * environment actions: pages that open, end, reload and load; sessions
 * that deliver in order and notice the other side's end; the user's close
 * requests and answers; timers. Each action of the model is one successor
 * here, and the code's effects are applied as the model applies the
 * action's outcome (a `send` appends to the edge's queue, `settle` ends
 * the request, timers arm and clear).
 *
 * {@link modelKey} maps a world onto the model's variables: the number of
 * distinct images is comparable to TLC's distinct-state count, and the
 * search depth to TLC's. Invariants are checked in every world; the
 * liveness properties by an SCC check under the model's weak fairness
 * (one fairness group per weakly fair action instance).
 */
import { Graph } from '../../model/graph';
import { initialTreeState, isHeld, resumedTreeState, treeStep } from '../step';
import type {
  ChildKey,
  ParentLink,
  TreeEffect,
  TreeEvent,
  TreeMessage,
  TreeState,
  TreeStepResult
} from '../types';

export type Win = 'r' | 'a' | 'b' | 'g';
export type Kid = Exclude<Win, 'r'>;

/** One config of `spec/tree/` (the TLA+ constants). */
export type TreeBounds = {
  readonly hasB: boolean;
  readonly bound: readonly Kid[];
  readonly policy: 'close' | 'keep';
  readonly reloaders: readonly Win[];
  readonly maxReloads: number;
  readonly enders: readonly Win[];
  readonly maxRequests: number;
  readonly targets: readonly Kid[];
  readonly forcing: readonly boolean[];
  readonly calls: readonly Kid[];
  /** Children whose edge either side may release (`Releasers`). */
  readonly releasers?: readonly Kid[];
  /** Session drops between live pages (`MaxDrops`). */
  readonly maxDrops?: number;
};

export type TreeStep = (state: TreeState, event: TreeEvent) => TreeStepResult;

/**
 * Environment mutants: what the shell, not `treeStep`, would get wrong
 * (the model's `MutantOpenWhileHeld`, `MutantDropCalls`,
 * `MutantNoOrphanTimer`, `MutantDropIsEnd`, `MutantNoGiveUp`,
 * `MutantReleaseCloses`).
 */
export type TreeShellMutant =
  | 'openWhileHeld'
  | 'dropCalls'
  | 'noOrphanTimer'
  | 'dropIsEnd'
  | 'noGiveUp'
  | 'releaseCloses';

export const TREE_INVARIANTS = [
  'RefusalClosesNothing',
  'NoUnaskedClose',
  'ClosingSetOnly',
  'LeavesFirst',
  'ReleaseRespected',
  'NoCloseWhileReachable',
  'Conformance'
] as const;
export const TREE_LIVENESS = [
  'CascadeCloses',
  'CallsSettle',
  'RequestCompletes',
  'HeldReleased',
  'OrphanResolves',
  'ForcedCloseCloses',
  'EdgeConverges',
  'ReleaseReaches'
] as const;
export type TreeProperty =
  | (typeof TREE_INVARIANTS)[number]
  | (typeof TREE_LIVENESS)[number];

export type TreeExploreOptions = {
  readonly bounds: TreeBounds;
  readonly step?: TreeStep;
  readonly shell?: readonly TreeShellMutant[];
  readonly check?: readonly TreeProperty[];
  readonly stateLimit?: number;
  /** Diagnostics: sees each world's model key, with the world and its trace. */
  readonly observe?: (
    key: string,
    world: World,
    trace: () => readonly string[]
  ) => void;
};

export type TreeViolation = {
  readonly trace: readonly string[];
  readonly detail: string;
};

export type TreeReport = {
  /** Distinct worlds (code states + environment). */
  readonly states: number;
  /** Distinct images under {@link modelKey}: comparable to TLC's count. */
  readonly modelStates: number;
  readonly edges: number;
  readonly depth: number;
  readonly seconds: number;
  readonly complete: boolean;
  readonly violations: ReadonlyMap<TreeProperty, TreeViolation>;
};

// ---------------------------------------------------------------------------
// World

type St = 'unborn' | 'live' | 'reloading' | 'gone';
type Note = 'none' | 'gone' | 'reload';
type Cd = 'idle' | 'pending' | 'settled';
type Phase =
  | 'none'
  | 'asking'
  | 'closing'
  | 'aborted'
  | 'done'
  | 'dead'
  | 'released';
type Link = 'up' | 'down';

export type World = {
  readonly st: Readonly<Record<Win, St>>;
  readonly page: Readonly<Record<Win, number>>;
  readonly reloads: number;
  /** The live page's tree state (null when the window has no live page). */
  readonly tree: Readonly<Record<Win, TreeState | null>>;
  /**
   * The child side of the edge as the last page left it (model `cv` while
   * the window has no live page; what the next page resumes). Null: unborn.
   */
  readonly held: Readonly<Record<Kid, ParentLink | null>>;
  readonly ep: Readonly<Record<Kid, number>>;
  readonly ec: Readonly<Record<Kid, number>>;
  readonly note: Readonly<Record<Kid, Note>>;
  readonly down: Readonly<Record<Kid, readonly TreeMessage[]>>;
  readonly up: Readonly<Record<Kid, readonly TreeMessage[]>>;
  /** The edge's session (E4). */
  readonly link: Readonly<Record<Kid, Link>>;
  readonly drops: number;
  readonly cd: Readonly<Record<Kid, Cd>>;
  /** Per request (index k - 1). */
  readonly phase: readonly Phase[];
  readonly target: readonly (Kid | '-')[];
  readonly opage: readonly number[];
  readonly forced: readonly boolean[];
  /** Armed timers: windows whose adopt timer runs; requests whose give-up runs. */
  readonly adopt: readonly Kid[];
  readonly giveUp: readonly number[];
  /** Children whose give-up timer on their parent runs. */
  readonly parentGiveUp: readonly Kid[];
  /** Children whose parent's give-up timer on them runs. */
  readonly childGiveUp: readonly Kid[];
  // Ghosts
  readonly closedBy: Readonly<Record<Win, number>>;
  readonly cause: Readonly<Record<Win, number>>;
  readonly consent: readonly (readonly Win[])[];
  readonly skipped: readonly (readonly Win[])[];
  readonly refusing: readonly (readonly Win[])[];
  readonly early: boolean;
  readonly freed: Readonly<Record<Kid, boolean>>;
  readonly gaveUp: Readonly<Record<Kid, boolean>>;
  readonly cut: Readonly<Record<Kid, boolean>>;
  /** Model `rel`: the parent page that released the child, plus one (0: none). */
  readonly rel: Readonly<Record<Kid, number>>;
};

type Mutable<T> = { -readonly [K in keyof T]: T[K] };
type Draft = {
  st: Record<Win, St>;
  page: Record<Win, number>;
  reloads: number;
  tree: Record<Win, TreeState | null>;
  held: Record<Kid, ParentLink | null>;
  ep: Record<Kid, number>;
  ec: Record<Kid, number>;
  note: Record<Kid, Note>;
  down: Record<Kid, TreeMessage[]>;
  up: Record<Kid, TreeMessage[]>;
  link: Record<Kid, Link>;
  drops: number;
  cd: Record<Kid, Cd>;
  phase: Phase[];
  target: (Kid | '-')[];
  opage: number[];
  forced: boolean[];
  adopt: Kid[];
  giveUp: number[];
  parentGiveUp: Kid[];
  childGiveUp: Kid[];
  closedBy: Record<Win, number>;
  cause: Record<Win, number>;
  consent: Win[][];
  skipped: Win[][];
  refusing: Win[][];
  early: boolean;
  freed: Record<Kid, boolean>;
  gaveUp: Record<Kid, boolean>;
  cut: Record<Kid, boolean>;
  rel: Record<Kid, number>;
};

function draft(w: World): Draft {
  const kids = <T>(
    r: Readonly<Record<Kid, readonly T[]>>
  ): Record<Kid, T[]> => ({
    a: [...r.a],
    b: [...r.b],
    g: [...r.g]
  });
  return {
    st: { ...w.st },
    page: { ...w.page },
    reloads: w.reloads,
    tree: { ...w.tree },
    held: { ...w.held },
    ep: { ...w.ep },
    ec: { ...w.ec },
    note: { ...w.note },
    down: kids(w.down),
    up: kids(w.up),
    link: { ...w.link },
    drops: w.drops,
    cd: { ...w.cd },
    phase: [...w.phase],
    target: [...w.target],
    opage: [...w.opage],
    forced: [...w.forced],
    adopt: [...w.adopt],
    giveUp: [...w.giveUp],
    parentGiveUp: [...w.parentGiveUp],
    childGiveUp: [...w.childGiveUp],
    closedBy: { ...w.closedBy },
    cause: { ...w.cause },
    consent: w.consent.map((s) => [...s]),
    skipped: w.skipped.map((s) => [...s]),
    refusing: w.refusing.map((s) => [...s]),
    early: w.early,
    freed: { ...w.freed },
    gaveUp: { ...w.gaveUp },
    cut: { ...w.cut },
    rel: { ...w.rel }
  };
}

const PAR: Readonly<Record<Kid, Win>> = { a: 'r', b: 'r', g: 'a' };
const reqId = (k: number): string => `k${k}`;
const reqIndex = (id: string): number => Number(id.slice(1));
const add = <T>(set: T[], x: T): void => {
  if (!set.includes(x)) {
    set.push(x);
    set.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  }
};

// ---------------------------------------------------------------------------
// Explorer

export function explore(options: TreeExploreOptions): TreeReport {
  const started = performance.now();
  const b = options.bounds;
  const machine = options.step ?? treeStep;
  const shell = new Set(options.shell ?? []);
  const checked = new Set<TreeProperty>(
    options.check ?? [...TREE_INVARIANTS, ...TREE_LIVENESS]
  );
  const W: readonly Win[] = b.hasB ? ['r', 'a', 'b', 'g'] : ['r', 'a', 'g'];
  const KIDS: readonly Kid[] = b.hasB ? ['a', 'b', 'g'] : ['a', 'g'];
  const kidsOf = (w: Win): Kid[] => KIDS.filter((c) => PAR[c] === w);
  const REQ = Array.from({ length: b.maxRequests }, (_, i) => i + 1);
  const isBound = (c: Kid): boolean => b.bound.includes(c);
  const releasers = b.releasers ?? [];
  const maxDrops = b.maxDrops ?? 0;

  // --- the model's variables, read from a world ----------------------------

  const cv = (w: World | Draft, c: Kid): string => {
    if (w.st[c] === 'live') return w.tree[c]?.parent?.status ?? 'none';
    return w.held[c]?.status ?? 'none';
  };
  const pv = (w: World | Draft, c: Kid): boolean =>
    w.tree[PAR[c]]?.children[c]?.linked === true;
  const rs = (w: World | Draft, k: number, x: Win): string =>
    w.tree[x]?.parts[reqId(k)]?.state ?? 'idle';
  const cl = (w: World | Draft, k: number, x: Win): readonly string[] =>
    w.tree[x]?.parts[reqId(k)]?.closeTo ?? [];
  const sessionUp = (w: World | Draft, c: Kid): boolean =>
    w.link[c] === 'up' &&
    cv(w, c) === 'up' &&
    w.st[c] === 'live' &&
    w.st[PAR[c]] === 'live' &&
    w.ep[c] === w.page[PAR[c]] &&
    w.ec[c] === w.page[c];
  const linked = (w: World | Draft, c: Kid): boolean =>
    sessionUp(w, c) && pv(w, c);
  /** Model `RelLives(c)`: the page that released c is still the live parent page. */
  const relLives = (w: World | Draft, c: Kid): boolean =>
    w.rel[c] === w.page[PAR[c]] + 1 && w.st[PAR[c]] === 'live';
  /** Model `CanReturn(c)`: c may still connect to its parent's current page. */
  const canReturn = (w: World | Draft, c: Kid): boolean =>
    (w.st[c] === 'live' || w.st[c] === 'reloading') &&
    (cv(w, c) === 'waiting' ||
      (cv(w, c) === 'up' && w.ep[c] === w.page[PAR[c]]));
  const settleCall = (d: Draft, c: Kid): void => {
    if (d.cd[c] === 'pending') d.cd[c] = 'settled';
  };
  const originLives = (w: World | Draft, k: number): boolean => {
    const t = w.target[k - 1] ?? '-';
    if (t === '-') return false;
    return w.st[PAR[t]] === 'live' && w.page[PAR[t]] === w.opage[k - 1];
  };
  const boundSubtree = (t: Kid): Win[] => [
    t,
    ...kidsOf(t)
      .filter(isBound)
      .flatMap((c) => boundSubtree(c))
  ];

  // --- firing the code -------------------------------------------------------

  type Issue = readonly [TreeProperty, string];

  /** Runs `event` through window `x`'s step and applies the effects. */
  function fire(d: Draft, x: Win, event: TreeEvent, issues: Issue[]): void {
    const pre = d.tree[x];
    if (pre === null) {
      issues.push([
        'Conformance',
        `event ${event.type} at ${x} without a page`
      ]);
      return;
    }
    const [next, effects] = machine(pre, event);
    d.tree[x] = next;
    // The asking window's own phase (the model's `phase`, asking -> closing).
    for (const [id, request] of Object.entries(next.own)) {
      const k = reqIndex(id);
      if (d.phase[k - 1] === 'asking' && request.phase === 'closing') {
        d.phase[k - 1] = 'closing';
      }
    }
    apply(d, x, effects, issues);
  }

  function apply(
    d: Draft,
    x: Win,
    effects: readonly TreeEffect[],
    issues: Issue[]
  ): void {
    for (const effect of effects) {
      switch (effect.type) {
        case 'send': {
          if (effect.to === 'parent') {
            if (x === 'r') {
              issues.push(['Conformance', 'the root sent to a parent']);
              break;
            }
            d.up[x as Kid].push(effect.message);
            if (effect.message.op === 'yes') {
              const k = reqIndex(effect.message.req);
              add(d.consent[k - 1] as Win[], x);
            }
          } else {
            const c = effect.child as Kid;
            if (PAR[c] !== x) {
              issues.push(['Conformance', `${x} sent to ${c}, not its child`]);
              break;
            }
            d.down[c].push(effect.message);
          }
          break;
        }
        case 'settle': {
          const k = reqIndex(effect.req);
          const result = effect.result;
          d.phase[k - 1] = result.closed
            ? 'done'
            : result.reason === 'refused' || result.reason === 'unreachable'
              ? 'aborted'
              : result.reason === 'released'
                ? 'released'
                : 'done';
          break;
        }
        case 'dropChild': {
          const c = effect.child as Kid;
          if (!shell.has('dropCalls') && d.cd[c] === 'pending')
            d.cd[c] = 'settled';
          break;
        }
        case 'armTimer': {
          const t = effect.timer;
          if (t.kind === 'adopt') add(d.adopt, x as Kid);
          else if (t.kind === 'forcedGiveUp') add(d.giveUp, reqIndex(t.req));
          else if (t.kind === 'parentGiveUp') add(d.parentGiveUp, x as Kid);
          else add(d.childGiveUp, t.child as Kid);
          break;
        }
        case 'clearTimer': {
          const t = effect.timer;
          if (t.kind === 'adopt') d.adopt = d.adopt.filter((c) => c !== x);
          else if (t.kind === 'forcedGiveUp') {
            const k = reqIndex(t.req);
            d.giveUp = d.giveUp.filter((j) => j !== k);
          } else if (t.kind === 'parentGiveUp')
            d.parentGiveUp = d.parentGiveUp.filter((c) => c !== x);
          else d.childGiveUp = d.childGiveUp.filter((c) => c !== t.child);
          break;
        }
        case 'askUser':
        case 'cancelAsk':
        case 'closeSelf':
        case 'dropParent':
          break;
      }
    }
  }

  // --- environment actions -----------------------------------------------------

  type Successor = {
    readonly world: World;
    readonly label: string;
    readonly group: number;
    readonly issues: readonly Issue[];
  };

  const groups = new Map<string, number>();
  const group = (name: string): number => {
    let g = groups.get(name);
    if (g === undefined) {
      g = groups.size;
      groups.set(name, g);
    }
    return g;
  };
  // Fix the numbering up front so it does not depend on exploration order.
  for (const x of W) group(`Load(${x})`);
  for (const c of KIDS) {
    for (const a of [
      'ChildDetect',
      'ParentDetect',
      'Readopt',
      'OrphanTimeout',
      'Cascade',
      'DeliverDown',
      'DeliverUp',
      'Respond',
      'DeliverUnlink',
      'DeliverUnlinkUp',
      'DeliverSync',
      'ChildGiveUp',
      'ParentGiveUp'
    ]) {
      group(`${a}(${c})`);
    }
  }
  for (const k of REQ) {
    for (const x of W) {
      group(`Decide(${k},${x})`);
      group(`CloseLeaf(${k},${x})`);
    }
    group(`ForcedGiveUp(${k})`);
  }
  const GROUPS = groups.size;
  const NONE = -1;

  /**
   * PageEnds(x, kind, last): one draft per subset of the goodbyes that are
   * lost. `d` already has the action's own changes.
   */
  function pageEnds(
    d: Draft,
    x: Win,
    kind: 'gone' | 'reload',
    last: readonly TreeMessage[]
  ): Draft[] {
    const tree = d.tree[x];
    const linkedKids = kidsOf(x).filter(
      (c) => cv(d, c) === 'up' && d.ep[c] === d.page[x]
    );
    if (x !== 'r') {
      const c = x as Kid;
      d.down[c] = [];
      d.up[c] = [...d.up[c], ...last];
      const link = tree?.parent ?? d.held[c];
      d.held[c] =
        link === null || link === undefined
          ? null
          : kind === 'reload' && link.status === 'up'
            ? { ...link, status: 'waiting' }
            : link;
      d.adopt = d.adopt.filter((y) => y !== c);
      d.parentGiveUp = d.parentGiveUp.filter((y) => y !== c);
    }
    for (const c of kidsOf(x)) {
      d.up[c] = [];
      if (d.cd[c] === 'pending') d.cd[c] = 'settled';
      d.childGiveUp = d.childGiveUp.filter((y) => y !== c);
    }
    for (const k of REQ) {
      const t = d.target[k - 1] ?? '-';
      if (t !== '-' && PAR[t] === x) {
        const ph = d.phase[k - 1];
        if (ph === 'asking' || ph === 'closing') d.phase[k - 1] = 'dead';
        d.giveUp = d.giveUp.filter((j) => j !== k);
      }
      const state = rs(d, k, x);
      if (state === 'asked' || state === 'accepted' || state === 'yes') {
        add(d.consent[k - 1] as Win[], x);
      }
      d.refusing[k - 1] = (d.refusing[k - 1] ?? []).filter((y) => y !== x);
    }
    d.tree[x] = null;
    const out: Draft[] = [];
    const n = linkedKids.length;
    for (let mask = 0; mask < 1 << n; mask++) {
      const e = mask === (1 << n) - 1 ? d : draft(freeze(d));
      linkedKids.forEach((c, i) => {
        if ((mask >> i) & 1) e.note[c] = kind;
      });
      out.push(e);
    }
    return out;
  }

  function successors(w: World): Successor[] {
    const out: Successor[] = [];
    const push = (
      d: Draft,
      label: string,
      g: number,
      issues: Issue[]
    ): void => {
      out.push({ world: freeze(d), label, group: g, issues });
    };
    const pushAll = (
      ds: Draft[],
      label: string,
      g: number,
      issues: Issue[]
    ): void => {
      ds.forEach((d, i) =>
        push(d, ds.length > 1 ? `${label} [goodbyes ${i}]` : label, g, issues)
      );
    };

    for (const c of KIDS) {
      const p = PAR[c];
      // Open(c)
      if (
        w.st[c] === 'unborn' &&
        w.st[p] === 'live' &&
        (shell.has('openWhileHeld') || !isHeld(w.tree[p] as TreeState))
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.st[c] = 'live';
        d.tree[c] = initialTreeState();
        d.ep[c] = d.page[p];
        d.ec[c] = d.page[c];
        d.link[c] = 'up';
        fire(
          d,
          c,
          { type: 'parentLinked', bound: isBound(c), policy: b.policy },
          issues
        );
        fire(
          d,
          p,
          { type: 'childLinked', child: c, bound: isBound(c) },
          issues
        );
        push(d, `Open(${c})`, NONE, issues);
      }
      // Call(c), Respond(c)
      if (b.calls.includes(c) && w.cd[c] === 'idle' && linked(w, c)) {
        const d = draft(w);
        d.cd[c] = 'pending';
        push(d, `Call(${c})`, NONE, []);
      }
      if (w.cd[c] === 'pending' && linked(w, c)) {
        const d = draft(w);
        d.cd[c] = 'settled';
        push(d, `Respond(${c})`, group(`Respond(${c})`), []);
      }
      // ChildDetect(c)
      if (
        cv(w, c) === 'up' &&
        w.st[c] === 'live' &&
        (w.st[p] !== 'live' || w.ep[c] !== w.page[p])
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        const told = w.note[c];
        d.note[c] = 'none';
        d.down[c] = [];
        fire(
          d,
          c,
          {
            type: 'parentEnded',
            goodbye:
              told === 'gone' ? 'gone' : told === 'reload' ? 'ending' : 'none'
          },
          issues
        );
        push(d, `ChildDetect(${c})`, group(`ChildDetect(${c})`), issues);
      }
      // ParentDetect(c)
      if (pv(w, c) && (w.st[c] !== 'live' || w.ec[c] !== w.page[c])) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.up[c] = [];
        if (d.cd[c] === 'pending') d.cd[c] = 'settled';
        fire(d, p, { type: 'childEnded', child: c }, issues);
        push(d, `ParentDetect(${c})`, group(`ParentDetect(${c})`), issues);
      }
      // Readopt(c), or (MutantReleaseCloses) the released child's adopt
      // timer runs out: its next page's session was ended untold.
      if (
        shell.has('releaseCloses') &&
        relLives(w, c) &&
        cv(w, c) === 'waiting' &&
        w.st[c] === 'live'
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.adopt = d.adopt.filter((y) => y !== c);
        fire(d, c, { type: 'timer', timer: { kind: 'adopt' } }, issues);
        push(d, `Readopt(${c})`, group(`Readopt(${c})`), issues);
      } else if (
        cv(w, c) === 'waiting' &&
        w.st[c] === 'live' &&
        w.st[p] === 'live'
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.ep[c] = d.page[p];
        d.ec[c] = d.page[c];
        d.link[c] = 'up';
        d.down[c] = [];
        d.up[c] = [];
        if (d.cd[c] === 'pending') d.cd[c] = 'settled';
        fire(
          d,
          c,
          { type: 'parentLinked', bound: isBound(c), policy: b.policy },
          issues
        );
        fire(
          d,
          p,
          { type: 'childLinked', child: c, bound: isBound(c) },
          issues
        );
        push(d, `Readopt(${c})`, group(`Readopt(${c})`), issues);
      }
      // OrphanTimeout(c)
      if (
        !shell.has('noOrphanTimer') &&
        cv(w, c) === 'waiting' &&
        w.st[c] === 'live' &&
        w.st[p] !== 'live'
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        if (!w.adopt.includes(c)) {
          issues.push([
            'Conformance',
            `${c} waits for its parent with no timer`
          ]);
        }
        d.adopt = d.adopt.filter((y) => y !== c);
        fire(d, c, { type: 'timer', timer: { kind: 'adopt' } }, issues);
        push(d, `OrphanTimeout(${c})`, group(`OrphanTimeout(${c})`), issues);
      }
      // Cascade(c)
      if (cv(w, c) === 'lost' && w.st[c] === 'live') {
        const d = draft(w);
        const issues: Issue[] = [];
        if (w.tree[c]?.closing.cascade !== true) {
          issues.push(['Conformance', `${c} is lost but does not close`]);
        }
        d.st[c] = 'gone';
        d.cause[c] = w.st[p] === 'gone' ? w.cause[p] : 0;
        pushAll(
          pageEnds(d, c, 'gone', []),
          `Cascade(${c})`,
          group(`Cascade(${c})`),
          issues
        );
      }
      // DeliverDown(c)
      const downHead = w.down[c][0];
      const reads =
        downHead !== undefined &&
        w.st[c] === 'live' &&
        cv(w, c) === 'up' &&
        w.link[c] === 'up';
      // DeliverUnlink(c), DeliverSync(c)
      if (reads && (downHead.op === 'unlink' || downHead.op === 'sync')) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.down[c] = d.down[c].slice(1);
        const unlink = downHead.op === 'unlink';
        if (unlink) d.freed[c] = true;
        fire(
          d,
          c,
          { type: 'received', from: 'parent', message: downHead },
          issues
        );
        // Freed: nothing more from the parent, no goodbye pending.
        if (unlink && cv(d, c) !== 'up') {
          d.down[c] = [];
          d.note[c] = 'none';
        }
        const a = unlink ? 'DeliverUnlink' : 'DeliverSync';
        push(d, `${a}(${c})`, group(`${a}(${c})`), issues);
      }
      if (reads && downHead.op !== 'unlink' && downHead.op !== 'sync') {
        const d = draft(w);
        const issues: Issue[] = [];
        d.down[c] = d.down[c].slice(1);
        if (downHead.op === 'ask') {
          const k = reqIndex(downHead.req);
          for (const e of kidsOf(c).filter(isBound)) {
            if ((w.st[e] === 'live' || w.st[e] === 'reloading') && !pv(w, e)) {
              add(d.skipped[k - 1] as Win[], e);
            }
          }
        }
        fire(
          d,
          c,
          { type: 'received', from: 'parent', message: downHead },
          issues
        );
        push(
          d,
          `DeliverDown(${c}, ${describe(downHead)})`,
          group(`DeliverDown(${c})`),
          issues
        );
      }
      // DeliverUp(c)
      const upHead = w.up[c][0];
      const hears =
        upHead !== undefined &&
        w.st[p] === 'live' &&
        pv(w, c) &&
        w.link[c] === 'up';
      // DeliverUnlinkUp(c)
      if (hears && upHead.op === 'unlink') {
        const d = draft(w);
        const issues: Issue[] = [];
        d.up[c] = [];
        d.cut[c] = true;
        fire(
          d,
          p,
          { type: 'received', from: 'child', child: c, message: upHead },
          issues
        );
        push(
          d,
          `DeliverUnlinkUp(${c})`,
          group(`DeliverUnlinkUp(${c})`),
          issues
        );
      }
      if (hears && upHead.op !== 'unlink') {
        const d = draft(w);
        const issues: Issue[] = [];
        d.up[c] = d.up[c].slice(1);
        fire(
          d,
          p,
          { type: 'received', from: 'child', child: c, message: upHead },
          issues
        );
        push(
          d,
          `DeliverUp(${c}, ${describe(upHead)})`,
          group(`DeliverUp(${c})`),
          issues
        );
      }
      // ParentRelease(c): also between the child's pages (T13)
      if (
        releasers.includes(c) &&
        w.st[p] === 'live' &&
        (pv(w, c) ||
          (!w.cut[c] && w.st[c] !== 'unborn' && w.ep[c] === w.page[p]))
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.up[c] = [];
        d.cut[c] = true;
        d.rel[c] = w.page[p] + 1;
        fire(d, p, { type: 'releaseChild', child: c }, issues);
        push(d, `ParentRelease(${c})`, NONE, issues);
      }
      // ForgetRelease(c): the remnant that keeps a release ends
      if (relLives(w, c) && !canReturn(w, c)) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.rel[c] = 0;
        fire(d, p, { type: 'childForgotten', child: c }, issues);
        push(d, `ForgetRelease(${c})`, NONE, issues);
      }
      // ChildRelease(c)
      if (releasers.includes(c) && cv(w, c) === 'up' && w.st[c] === 'live') {
        const d = draft(w);
        const issues: Issue[] = [];
        d.freed[c] = true;
        d.refusing = d.refusing.map((s) => s.filter((y) => y !== c));
        d.down[c] = [];
        d.note[c] = 'none';
        fire(d, c, { type: 'releaseParent' }, issues);
        push(d, `ChildRelease(${c})`, NONE, issues);
      }
      // Drop(c)
      if (w.drops < maxDrops && sessionUp(w, c)) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.drops += 1;
        d.link[c] = 'down';
        d.down[c] = [];
        d.up[c] = [];
        settleCall(d, c);
        if (shell.has('dropIsEnd')) {
          fire(d, c, { type: 'parentEnded', goodbye: 'gone' }, issues);
        } else {
          fire(d, c, { type: 'parentSession', up: false }, issues);
        }
        fire(d, p, { type: 'childSession', child: c, up: false }, issues);
        push(d, `Drop(${c})`, NONE, issues);
      }
      // Reconnect(c)
      if (
        w.link[c] === 'down' &&
        cv(w, c) === 'up' &&
        w.st[c] === 'live' &&
        w.st[p] === 'live' &&
        w.ep[c] === w.page[p] &&
        w.ec[c] === w.page[c]
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        d.link[c] = 'up';
        d.down[c] = [];
        d.up[c] = [];
        fire(d, p, { type: 'childSession', child: c, up: true }, issues);
        fire(d, c, { type: 'parentSession', up: true }, issues);
        push(d, `Reconnect(${c})`, NONE, issues);
      }
      // ChildGiveUp(c)
      if (
        !shell.has('noGiveUp') &&
        w.link[c] === 'down' &&
        cv(w, c) === 'up' &&
        w.st[c] === 'live'
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        if (!w.parentGiveUp.includes(c)) {
          issues.push([
            'Conformance',
            `${c} holds an unreachable parent with no timer`
          ]);
        }
        d.parentGiveUp = d.parentGiveUp.filter((y) => y !== c);
        d.gaveUp[c] = true;
        d.note[c] = 'none';
        d.down[c] = [];
        fire(d, c, { type: 'timer', timer: { kind: 'parentGiveUp' } }, issues);
        push(d, `ChildGiveUp(${c})`, group(`ChildGiveUp(${c})`), issues);
      }
      // ParentGiveUp(c)
      if (!shell.has('noGiveUp') && w.link[c] === 'down' && pv(w, c)) {
        const d = draft(w);
        const issues: Issue[] = [];
        if (!w.childGiveUp.includes(c)) {
          issues.push([
            'Conformance',
            `${p} holds unreachable ${c} with no timer`
          ]);
        }
        d.childGiveUp = d.childGiveUp.filter((y) => y !== c);
        d.cut[c] = true;
        d.up[c] = [];
        fire(
          d,
          p,
          { type: 'timer', timer: { kind: 'childGiveUp', child: c } },
          issues
        );
        push(d, `ParentGiveUp(${c})`, group(`ParentGiveUp(${c})`), issues);
      }
    }

    for (const x of W) {
      // End(x)
      if (
        b.enders.includes(x) &&
        (w.st[x] === 'live' || w.st[x] === 'reloading')
      ) {
        const d = draft(w);
        if (w.st[x] === 'live') {
          d.st[x] = 'gone';
          pushAll(pageEnds(d, x, 'gone', []), `End(${x})`, NONE, []);
        } else {
          d.st[x] = 'gone';
          push(d, `End(${x})`, NONE, []);
        }
      }
      // Reload(x)
      if (
        b.reloaders.includes(x) &&
        w.reloads < b.maxReloads &&
        w.st[x] === 'live'
      ) {
        const d = draft(w);
        d.st[x] = 'reloading';
        d.reloads += 1;
        pushAll(pageEnds(d, x, 'reload', []), `Reload(${x})`, NONE, []);
      }
      // Load(x)
      if (w.st[x] === 'reloading') {
        const d = draft(w);
        const issues: Issue[] = [];
        d.st[x] = 'live';
        d.page[x] += 1;
        const link = x === 'r' ? null : w.held[x as Kid];
        if (link === null) {
          d.tree[x] = initialTreeState();
        } else {
          const [state, effects] = resumedTreeState(link);
          d.tree[x] = state;
          apply(d, x, effects, issues);
        }
        push(d, `Load(${x})`, group(`Load(${x})`), issues);
      }
    }

    for (const k of REQ) {
      // Request(k, t, f)
      if (w.phase[k - 1] === 'none' && (k === 1 || w.phase[k - 2] !== 'none')) {
        for (const t of b.targets) {
          if (!KIDS.includes(t)) continue;
          // Also while the session is down: Reconnect re-sends it.
          const hung =
            w.link[t] === 'down' && pv(w, t) && w.st[PAR[t]] === 'live';
          if (!linked(w, t) && !hung) continue;
          for (const f of b.forcing) {
            const d = draft(w);
            const issues: Issue[] = [];
            d.phase[k - 1] = f ? 'closing' : 'asking';
            d.target[k - 1] = t;
            d.opage[k - 1] = d.page[PAR[t]];
            d.forced[k - 1] = f;
            fire(
              d,
              PAR[t],
              { type: 'request', req: reqId(k), child: t, forced: f },
              issues
            );
            push(d, `Request(${k}, ${t}${f ? ', forced' : ''})`, NONE, issues);
          }
        }
      }
      for (const x of W) {
        const tree = w.tree[x];
        if (tree === null || w.st[x] !== 'live') continue;
        // Decide(k, x, yes)
        if (rs(w, k, x) === 'asked') {
          for (const yes of [true, false]) {
            const d = draft(w);
            const issues: Issue[] = [];
            if (!yes) add(d.refusing[k - 1] as Win[], x);
            fire(d, x, { type: 'decide', req: reqId(k), yes }, issues);
            push(
              d,
              `Decide(${k}, ${x}, ${yes ? 'yes' : 'no'})`,
              group(`Decide(${k},${x})`),
              issues
            );
          }
        }
        // CloseLeaf(k, x)
        if (tree.closing.report.includes(reqId(k))) {
          const d = draft(w);
          const issues: Issue[] = [];
          d.early =
            w.early ||
            cl(w, k, x).some((e) => {
              const c = e as Kid;
              return (
                w.st[c] === 'live' &&
                cv(w, c) === 'up' &&
                w.ep[c] === w.page[x] &&
                !w.cut[c]
              );
            });
          d.st[x] = 'gone';
          d.closedBy[x] = k;
          d.cause[x] = k;
          pushAll(
            pageEnds(d, x, 'gone', [{ op: 'closed', req: reqId(k) }]),
            `CloseLeaf(${k}, ${x})`,
            group(`CloseLeaf(${k},${x})`),
            issues
          );
        }
      }
      // ForcedGiveUp(k)
      const t = w.target[k - 1] ?? '-';
      if (
        w.forced[k - 1] === true &&
        w.phase[k - 1] === 'closing' &&
        t !== '-' &&
        !pv(w, t) &&
        originLives(w, k)
      ) {
        const d = draft(w);
        const issues: Issue[] = [];
        if (!w.giveUp.includes(k)) {
          issues.push([
            'Conformance',
            `forced request ${k} waits with no timer`
          ]);
        }
        d.giveUp = d.giveUp.filter((j) => j !== k);
        fire(
          d,
          PAR[t],
          { type: 'timer', timer: { kind: 'forcedGiveUp', req: reqId(k) } },
          issues
        );
        push(d, `ForcedGiveUp(${k})`, group(`ForcedGiveUp(${k})`), issues);
      }
    }
    return out;
  }

  // --- properties ------------------------------------------------------------

  function invariantIssues(w: World): Issue[] {
    const issues: Issue[] = [];
    for (const k of REQ) {
      const refusing = w.refusing[k - 1] ?? [];
      const consent = w.consent[k - 1] ?? [];
      const skipped = w.skipped[k - 1] ?? [];
      const t = w.target[k - 1] ?? '-';
      for (const x of W) {
        if (refusing.length > 0 && w.cause[x] === k) {
          issues.push([
            'RefusalClosesNothing',
            `${x} closed for request ${k}, refused by ${refusing.join(',')}`
          ]);
        }
        if (
          w.cause[x] === k &&
          w.forced[k - 1] !== true &&
          !consent.includes(x) &&
          !skipped.includes(x)
        ) {
          issues.push([
            'NoUnaskedClose',
            `${x} closed for request ${k} without consent`
          ]);
        }
        if (
          w.closedBy[x] === k &&
          (t === '-' || !boundSubtree(t).includes(x))
        ) {
          issues.push(['ClosingSetOnly', `request ${k} closed ${x}`]);
        }
      }
    }
    if (w.early)
      issues.push([
        'LeavesFirst',
        'a window closed before a child it told to close'
      ]);
    for (const c of KIDS) {
      if (w.freed[c] && cv(w, c) === 'lost') {
        issues.push(['ReleaseRespected', `released ${c} is lost`]);
      }
      if (relLives(w, c) && !w.gaveUp[c] && cv(w, c) === 'lost') {
        issues.push([
          'ReleaseRespected',
          `${c} is lost while the page that released it lives`
        ]);
      }
      if (
        cv(w, c) === 'lost' &&
        w.st[PAR[c]] === 'live' &&
        w.ep[c] === w.page[PAR[c]] &&
        !w.gaveUp[c]
      ) {
        issues.push([
          'NoCloseWhileReachable',
          `${c} is lost while its parent's page lives`
        ]);
      }
      // The code's view of the session agrees with the edge's.
      if (cv(w, c) === 'up' && w.st[c] === 'live') {
        const parent = w.tree[c]?.parent;
        if ((parent?.reachable !== false) !== (w.link[c] === 'up')) {
          issues.push(['Conformance', `${c}: reachable disagrees with link`]);
        }
      }
    }
    // The code decides what the model enables, no more, no less.
    for (const x of W) {
      const tree = w.tree[x];
      if (tree === null || w.st[x] !== 'live') continue;
      for (const k of REQ) {
        const leaf =
          rs(w, k, x) === 'closing' &&
          cl(w, k, x).every((e) => !pv(w, e as Kid));
        if (leaf !== tree.closing.report.includes(reqId(k))) {
          issues.push([
            'Conformance',
            `${x} ${leaf ? 'does not close' : 'closes'} for request ${k}`
          ]);
        }
      }
      if (x !== 'r' && tree.closing.cascade !== (cv(w, x as Kid) === 'lost')) {
        issues.push([
          'Conformance',
          `${x}: cascade flag disagrees with its edge`
        ]);
      }
    }
    return issues;
  }

  type Live = {
    readonly name: TreeProperty;
    readonly label: string;
    readonly p: (w: World) => boolean;
    readonly q: (w: World) => boolean;
  };
  const live: Live[] = [];
  for (const c of KIDS.filter(isBound)) {
    live.push({
      name: 'CascadeCloses',
      label: c,
      p: (w) => w.st[PAR[c]] === 'gone' && w.st[c] !== 'unborn',
      q: (w) => w.st[c] === 'gone' || w.freed[c]
    });
  }
  for (const c of KIDS) {
    live.push({
      name: 'CallsSettle',
      label: c,
      p: (w) => w.cd[c] === 'pending',
      q: (w) => w.cd[c] === 'settled'
    });
    live.push({
      name: 'OrphanResolves',
      label: c,
      p: (w) => cv(w, c) === 'waiting' && w.st[c] === 'live',
      q: (w) => cv(w, c) !== 'waiting' || w.st[c] !== 'live'
    });
    live.push({
      name: 'ReleaseReaches',
      label: c,
      p: (w) => relLives(w, c) && w.st[c] === 'live',
      q: (w) =>
        w.freed[c] ||
        w.gaveUp[c] ||
        cv(w, c) === 'none' ||
        w.st[c] !== 'live' ||
        !relLives(w, c)
    });
    live.push({
      name: 'EdgeConverges',
      label: c,
      p: (w) => w.link[c] === 'down',
      q: (w) =>
        w.link[c] === 'up' ||
        (!pv(w, c) && !(cv(w, c) === 'up' && w.st[c] === 'live'))
    });
  }
  for (const k of REQ) {
    live.push({
      name: 'RequestCompletes',
      label: String(k),
      p: (w) => w.phase[k - 1] === 'asking' || w.phase[k - 1] === 'closing',
      q: (w) =>
        ['aborted', 'done', 'dead', 'released'].includes(
          w.phase[k - 1] ?? 'none'
        )
    });
    for (const x of W) {
      live.push({
        name: 'HeldReleased',
        label: `${k},${x}`,
        p: (w) => rs(w, k, x) !== 'idle',
        q: (w) => rs(w, k, x) === 'idle' || w.st[x] === 'gone'
      });
    }
    live.push({
      name: 'ForcedCloseCloses',
      label: String(k),
      p: (w) =>
        w.forced[k - 1] === true &&
        (w.phase[k - 1] === 'closing' || w.phase[k - 1] === 'done'),
      q: (w) => {
        const t = w.target[k - 1] ?? '-';
        return (
          t !== '-' &&
          (w.st[t] === 'gone' ||
            !originLives(w, k) ||
            w.phase[k - 1] === 'released' ||
            w.freed[t] ||
            w.gaveUp[t])
        );
      }
    });
  }

  // --- search ----------------------------------------------------------------

  const ids = new Map<string, number>();
  const modelKeys = new Set<string>();
  const parentOf: number[] = [];
  const labelOf: string[] = [];
  const depthOf: number[] = [];
  const pList: number[][] = live.map(() => []);
  const qList: number[][] = live.map(() => []);
  const graph = new Graph();
  const violations = new Map<TreeProperty, TreeViolation>();
  let complete = true;

  const trace = (id: number, last?: string): string[] => {
    const steps: string[] = last === undefined ? [] : [last];
    for (let s = id; s > 0; s = parentOf[s] ?? 0) steps.push(labelOf[s] ?? '?');
    return steps.reverse();
  };
  const record = (issue: Issue, id: number, last?: string): void => {
    const [property, detail] = issue;
    if (!checked.has(property) || violations.has(property)) return;
    violations.set(property, { trace: trace(id, last), detail });
  };

  const init = initialWorld(REQ.length);
  const queue: (World | undefined)[] = [init];
  ids.set(JSON.stringify(init), 0);
  parentOf.push(-1);
  labelOf.push('init');
  depthOf.push(0);
  const words = Math.max(1, Math.ceil(GROUPS / 30));

  for (let id = 0; id < queue.length; id++) {
    const w = queue[id];
    if (w === undefined) break;
    queue[id] = undefined;
    const mk = modelKey(w, W, KIDS, REQ.length);
    modelKeys.add(mk);
    options.observe?.(mk, w, () => trace(id));
    for (const issue of invariantIssues(w)) record(issue, id);
    live.forEach((l, i) => {
      if (l.p(w)) pList[i]?.push(id);
      if (l.q(w)) qList[i]?.push(id);
    });
    const out: [number, number][] = [];
    const enabled = new Array<number>(words).fill(0);
    for (const s of successors(w)) {
      const key = JSON.stringify(s.world);
      let target = ids.get(key);
      if (target === undefined) {
        target = queue.length;
        ids.set(key, target);
        queue.push(s.world);
        parentOf.push(id);
        labelOf.push(s.label);
        depthOf.push((depthOf[id] ?? 0) + 1);
      }
      for (const issue of s.issues) record(issue, id, s.label);
      if (target !== id && s.group >= 0) {
        const i = Math.floor(s.group / 30);
        enabled[i] = (enabled[i] ?? 0) | (1 << (s.group % 30));
      }
      out.push([target, s.group]);
    }
    graph.addState(out, enabled);
    if (options.stateLimit !== undefined && queue.length > options.stateLimit) {
      complete = false;
      break;
    }
  }

  if (complete) {
    const n = graph.states;
    live.forEach((l, i) => {
      if (!checked.has(l.name) || violations.has(l.name)) return;
      const p = new Uint8Array(n);
      const q = new Uint8Array(n);
      for (const s of pList[i] ?? []) p[s] = 1;
      for (const s of qList[i] ?? []) q[s] = 1;
      const notQ = (x: number): boolean => q[x] === 0;
      const after = graph.reachableWithin((x) => p[x] === 1, notQ);
      const inside = (x: number): boolean => after[x] === 1;
      const s = graph.findFairCycle(GROUPS, inside, inside);
      if (s >= 0) {
        record(
          [l.name, `${l.name}(${l.label}) fails in a fair behaviour`],
          s,
          '(fair cycle or fair stuttering here)'
        );
      }
    });
  }

  return {
    states: graph.states,
    modelStates: modelKeys.size,
    edges: graph.edges,
    depth: depthOf.reduce((a, x) => Math.max(a, x), 0),
    seconds: (performance.now() - started) / 1000,
    complete,
    violations
  };
}

function freeze(d: Draft): World {
  return d as Mutable<World> as World;
}

function initialWorld(requests: number): World {
  const perWin = <T>(f: (x: Win) => T): Record<Win, T> => ({
    r: f('r'),
    a: f('a'),
    b: f('b'),
    g: f('g')
  });
  const perKid = <T>(f: () => T): Record<Kid, T> => ({
    a: f(),
    b: f(),
    g: f()
  });
  return {
    st: perWin((x) => (x === 'r' ? 'live' : 'unborn')),
    page: perWin(() => 0),
    reloads: 0,
    tree: perWin((x) => (x === 'r' ? initialTreeState() : null)),
    held: perKid(() => null),
    ep: perKid(() => 0),
    ec: perKid(() => 0),
    note: perKid(() => 'none' as const),
    down: perKid(() => []),
    up: perKid(() => []),
    link: perKid(() => 'up' as const),
    drops: 0,
    cd: perKid(() => 'idle' as const),
    phase: Array.from({ length: requests }, () => 'none' as const),
    target: Array.from({ length: requests }, () => '-' as const),
    opage: Array.from({ length: requests }, () => 0),
    forced: Array.from({ length: requests }, () => false),
    adopt: [],
    giveUp: [],
    parentGiveUp: [],
    childGiveUp: [],
    closedBy: perWin(() => 0),
    cause: perWin(() => 0),
    consent: Array.from({ length: requests }, () => []),
    skipped: Array.from({ length: requests }, () => []),
    refusing: Array.from({ length: requests }, () => []),
    early: false,
    freed: perKid(() => false),
    gaveUp: perKid(() => false),
    cut: perKid(() => false),
    rel: perKid(() => 0)
  };
}

function describe(m: TreeMessage): string {
  if (m.op === 'unlink') return 'unlink';
  if (m.op === 'sync') return `sync ${m.reqs.join(',')}`;
  return `${m.op} ${m.req}`;
}

// ---------------------------------------------------------------------------
// Refinement mapping

/**
 * The model state a world stands for: the value of every variable of
 * `WindowTree.tla`. Counting distinct images gives the number TLC reports.
 */
export function modelKey(
  w: World,
  W: readonly Win[],
  KIDS: readonly Kid[],
  requests: number
): string {
  const REQ = Array.from({ length: requests }, (_, i) => i + 1);
  const part = (k: number, x: Win) => w.tree[x]?.parts[`k${k}`];
  const cv = (c: Kid): string =>
    w.st[c] === 'live'
      ? (w.tree[c]?.parent?.status ?? 'none')
      : (w.held[c]?.status ?? 'none');
  const msg = (m: TreeMessage): string =>
    m.op === 'unlink'
      ? 'unlink'
      : m.op === 'sync'
        ? `sync:${[...m.reqs].sort().join(',')}`
        : `${m.req}:${m.op}`;
  const sorted = (xs: readonly string[]): string[] => [...xs].sort();
  return JSON.stringify([
    W.map((x) => w.st[x]),
    W.map((x) => w.page[x]),
    w.reloads,
    KIDS.map(cv),
    KIDS.map((c) => w.ep[c]),
    KIDS.map((c) => w.tree[PAR[c]]?.children[c]?.linked === true),
    KIDS.map((c) => w.ec[c]),
    KIDS.map((c) => w.note[c]),
    KIDS.map((c) => w.down[c].map(msg)),
    KIDS.map((c) => w.up[c].map(msg)),
    KIDS.map((c) => w.link[c]),
    w.drops,
    w.phase,
    w.target,
    w.opage,
    w.forced,
    REQ.map((k) => W.map((x) => part(k, x)?.state ?? 'idle')),
    REQ.map((k) => W.map((x) => sorted(part(k, x)?.asked ?? []))),
    REQ.map((k) => W.map((x) => sorted(part(k, x)?.closeTo ?? []))),
    REQ.map((k) => KIDS.map((c) => part(k, PAR[c])?.answers[c] ?? 'none')),
    KIDS.map((c) => w.cd[c]),
    W.map((x) => w.closedBy[x]),
    W.map((x) => w.cause[x]),
    w.consent.map((s) => sorted(s)),
    w.skipped.map((s) => sorted(s)),
    w.refusing.map((s) => sorted(s)),
    w.early,
    KIDS.map((c) => w.freed[c]),
    KIDS.map((c) => w.gaveUp[c]),
    KIDS.map((c) => w.cut[c]),
    KIDS.map((c) => w.rel[c])
  ]);
}

export type { ChildKey };
