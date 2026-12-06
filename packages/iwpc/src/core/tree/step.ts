import type {
  ChildKey,
  ChildLink,
  OwnRequest,
  ParentLink,
  Part,
  ReloadPolicy,
  RequestId,
  TreeEffect,
  TreeEvent,
  TreeMessage,
  TreeState,
  TreeStepResult
} from './types';

/**
 * The window-tree state machine of one window: one branch per action of
 * `spec/tree/WindowTree.tla` (named in each comment). Pure; the shell runs
 * the effects in order.
 *
 * Ordering matters for conformance: when one event sends several messages
 * on the same edge, they go in the order the requests reached this window
 * (`own` and `parts` keep insertion order), which in a tree is the order
 * the model's request indices give them.
 */

const NO_EFFECTS: readonly TreeEffect[] = [];

/**
 * A table entry, own properties only: request ids and child keys come from
 * other windows, and `'toString'` or `'constructor'` must not find
 * `Object.prototype`'s (#82, finding 21).
 */
function entry<T>(
  table: Readonly<Record<string, T>>,
  key: string
): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Sets an own entry; `'__proto__'` is a key like any other. */
function put<T>(table: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(table, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

export function initialTreeState(): TreeState {
  return {
    parent: null,
    children: {},
    parts: {},
    own: {},
    closing: { cascade: false, report: [] }
  };
}

/**
 * Load: the next page of a window that has a parent (after a reload). It
 * inherits the edge's side as the last page left it (the shell keeps it in
 * `sessionStorage`): a page that was connected waits for its parent again,
 * one bound to a parent that is gone closes (T1). Requests are not
 * inherited: the next page knows nothing of them.
 */
export function resumedTreeState(parent: ParentLink): TreeStepResult {
  const status = parent.status === 'up' ? 'waiting' : parent.status;
  const state: TreeState = {
    ...initialTreeState(),
    parent: { ...parent, status }
  };
  if (status === 'waiting') {
    return [state, [{ type: 'armTimer', timer: { kind: 'adopt' } }]];
  }
  if (status === 'lost') {
    const effects: TreeEffect[] = [];
    return [withCascade(state, effects), effects];
  }
  return [state, NO_EFFECTS];
}

/** T4: a window taking part in a close request opens nothing. */
export function isHeld(state: TreeState): boolean {
  return Object.keys(state.parts).length > 0;
}

/** Children whose session is up and whose lifetime is bound to this window. */
export function boundLinked(state: TreeState): ChildKey[] {
  return Object.keys(state.children)
    .filter((c) => {
      const link = entry(state.children, c);
      return link?.linked === true && link.bound;
    })
    .sort();
}

function linked(state: TreeState, child: ChildKey): boolean {
  return entry(state.children, child)?.linked === true;
}

export function treeStep(state: TreeState, event: TreeEvent): TreeStepResult {
  switch (event.type) {
    case 'parentLinked':
      return onParentLinked(state, event.bound, event.policy);
    case 'parentEnded':
      return onParentEnded(state, event.goodbye);
    case 'childLinked':
      return onChildLinked(state, event.child, event.bound);
    case 'childEnded':
      return onChildEnded(state, event.child);
    case 'received':
      return event.from === 'parent'
        ? onFromParent(state, event.message)
        : onFromChild(state, event.child, event.message);
    case 'request':
      return onRequest(state, event.req, event.child, event.forced);
    case 'decide':
      return onDecide(state, event.req, event.yes);
    case 'timer':
      return event.timer.kind === 'adopt'
        ? onAdoptTimeout(state)
        : onForcedGiveUp(state, event.timer.req);
  }
}

// ---------------------------------------------------------------------------
// The edge to the parent

/** Open / Readopt, child side: connected to the parent's current page. */
function onParentLinked(
  state: TreeState,
  bound: boolean,
  policy: ReloadPolicy
): TreeStepResult {
  const effects: TreeEffect[] = [];
  if (state.parent?.status === 'waiting') {
    effects.push({ type: 'clearTimer', timer: { kind: 'adopt' } });
  }
  return [{ ...state, parent: { status: 'up', bound, policy } }, effects];
}

/**
 * ChildDetect: the parent's page ended. Lets go of every request that page
 * passed down (telling the children asked, T8), then: policy `keep` and no
 * word that the parent is gone: wait for the tab; else a bound window must
 * close (T1), an unbound one is a root.
 */
function onParentEnded(
  state: TreeState,
  goodbye: 'gone' | 'ending' | 'none'
): TreeStepResult {
  const parent = state.parent;
  if (parent?.status !== 'up') return [state, NO_EFFECTS];
  const effects: TreeEffect[] = [];
  const parts: Record<RequestId, Part> = {};
  const releases = new Map<ChildKey, RequestId[]>();
  for (const [req, part] of Object.entries(state.parts)) {
    if (part.state === 'closing') {
      put(parts, req, part);
      continue;
    }
    if (part.state === 'asked' || part.state === 'accepted') {
      effects.push({ type: 'cancelAsk', req });
    }
    for (const d of part.asked) {
      if (!linked(state, d)) continue;
      const list = releases.get(d) ?? [];
      list.push(req);
      releases.set(d, list);
    }
  }
  for (const [d, reqs] of releases) {
    for (const req of reqs) {
      effects.push({
        type: 'send',
        to: 'child',
        child: d,
        message: { op: 'release', req }
      });
    }
  }
  const waits = parent.policy === 'keep' && goodbye !== 'gone';
  const status = waits ? 'waiting' : parent.bound ? 'lost' : 'none';
  let next: TreeState = { ...state, parts, parent: { ...parent, status } };
  if (status === 'waiting') {
    effects.push({ type: 'armTimer', timer: { kind: 'adopt' } });
  } else if (status === 'lost') {
    next = withCascade(next, effects);
  }
  return [next, effects];
}

/** OrphanTimeout: nobody came back; a bound window closes, else a root. */
function onAdoptTimeout(state: TreeState): TreeStepResult {
  const parent = state.parent;
  if (parent?.status !== 'waiting') return [state, NO_EFFECTS];
  const effects: TreeEffect[] = [];
  let next: TreeState = {
    ...state,
    parent: { ...parent, status: parent.bound ? 'lost' : 'none' }
  };
  if (parent.bound) next = withCascade(next, effects);
  return [next, effects];
}

function withCascade(state: TreeState, effects: TreeEffect[]): TreeState {
  if (state.closing.cascade) return state;
  effects.push({ type: 'closeSelf', report: null });
  return { ...state, closing: { ...state.closing, cascade: true } };
}

// ---------------------------------------------------------------------------
// Edges to children

/**
 * Open / Readopt, parent side. A request that is not forced and targeted
 * the child's old page ends with it (T11, `reloaded`). The child joins
 * what this window is in the middle of (T5): told to close if this page
 * forced it closed, asked if this window is being asked, told to close if
 * this window is closing for a request the child consented to.
 */
function onChildLinked(
  state: TreeState,
  child: ChildKey,
  bound: boolean
): TreeStepResult {
  const effects: TreeEffect[] = [];
  const children: Record<ChildKey, ChildLink> = {
    ...state.children,
    [child]: { linked: true, bound }
  };
  const own: Record<RequestId, OwnRequest> = {};
  const rejoin: TreeMessage[] = [];
  for (const [req, request] of Object.entries(state.own)) {
    if (request.target !== child) {
      put(own, req, request);
      continue;
    }
    if (request.forced) {
      put(own, req, request);
      if (request.phase === 'closing') {
        effects.push({
          type: 'clearTimer',
          timer: { kind: 'forcedGiveUp', req }
        });
      }
      rejoin.push({ op: 'close', req, forced: true });
      continue;
    }
    effects.push({
      type: 'settle',
      req,
      result: { closed: false, reason: 'reloaded' }
    });
  }
  const parts: Record<RequestId, Part> = {};
  for (const [req, part] of Object.entries(state.parts)) {
    if ((part.state === 'asked' || part.state === 'accepted') && bound) {
      const answers = { ...part.answers };
      delete answers[child];
      put(parts, req, {
        ...part,
        asked: part.asked.includes(child) ? part.asked : [...part.asked, child],
        answers
      });
      rejoin.push({ op: 'ask', req });
      continue;
    }
    if (part.state === 'closing' && part.closeTo.includes(child)) {
      rejoin.push({ op: 'close', req, forced: part.forced });
    }
    put(parts, req, part);
  }
  for (const message of rejoin)
    effects.push({ type: 'send', to: 'child', child: child, message });
  return [{ ...state, children, own, parts }, effects];
}

/**
 * ParentDetect: a child's page ended. A request that is not forced and
 * targeted it ends (`gone`); a forced one waits for the window to come
 * back, for a while. Parts waiting on this child may now answer or close.
 */
function onChildEnded(state: TreeState, child: ChildKey): TreeStepResult {
  const link = entry(state.children, child);
  if (link?.linked !== true) return [state, NO_EFFECTS];
  const effects: TreeEffect[] = [];
  const own: Record<RequestId, OwnRequest> = {};
  for (const [req, request] of Object.entries(state.own)) {
    if (request.target === child && request.phase !== 'done') {
      if (!request.forced) {
        effects.push({
          type: 'settle',
          req,
          result: { closed: false, reason: 'gone' }
        });
        continue;
      }
      if (request.phase === 'closing') {
        effects.push({
          type: 'armTimer',
          timer: { kind: 'forcedGiveUp', req }
        });
      }
    }
    put(own, req, request);
  }
  const next: TreeState = {
    ...state,
    own,
    children: { ...state.children, [child]: { ...link, linked: false } }
  };
  return progress(next, effects);
}

/** ForcedGiveUp: the forced target did not come back; report it closed. */
function onForcedGiveUp(state: TreeState, req: RequestId): TreeStepResult {
  const request = entry(state.own, req);
  if (
    request === undefined ||
    !request.forced ||
    request.phase !== 'closing' ||
    linked(state, request.target)
  ) {
    return [state, NO_EFFECTS];
  }
  return [
    { ...state, own: { ...state.own, [req]: { ...request, phase: 'done' } } },
    [{ type: 'settle', req, result: { closed: true } }]
  ];
}

// ---------------------------------------------------------------------------
// Close requests

/** Request: ask the child's closing set (or, forced, close it). */
function onRequest(
  state: TreeState,
  req: RequestId,
  child: ChildKey,
  forced: boolean
): TreeStepResult {
  if (!linked(state, child) || entry(state.own, req) !== undefined) {
    return [state, NO_EFFECTS];
  }
  const own = {
    ...state.own,
    [req]: {
      target: child,
      forced,
      phase: forced ? 'closing' : 'asking'
    } as const
  };
  const message: TreeMessage = forced
    ? { op: 'close', req, forced: true }
    : { op: 'ask', req };
  return [
    { ...state, own },
    [{ type: 'send', to: 'child', child: child, message }]
  ];
}

/** DeliverDown: a message from the parent. */
function onFromParent(state: TreeState, message: TreeMessage): TreeStepResult {
  if (state.parent?.status !== 'up') return [state, NO_EFFECTS];
  const req = message.req;
  const part = entry(state.parts, req);
  switch (message.op) {
    case 'ask': {
      if (part !== undefined) return [state, NO_EFFECTS];
      const asked = boundLinked(state);
      const effects: TreeEffect[] = asked.map((d) => ({
        type: 'send',
        to: 'child',
        child: d,
        message: { op: 'ask', req }
      }));
      effects.push({ type: 'askUser', req });
      const parts = {
        ...state.parts,
        [req]: {
          state: 'asked',
          forced: false,
          asked,
          closeTo: [],
          answers: {}
        } as const
      };
      return [{ ...state, parts }, effects];
    }
    case 'close': {
      const effects: TreeEffect[] = [];
      if (part?.state === 'asked' || part?.state === 'accepted') {
        effects.push({ type: 'cancelAsk', req });
      }
      const closeTo = message.forced
        ? boundLinked(state)
        : (part?.asked ?? []).filter(
            (d) =>
              (part === undefined ? undefined : entry(part.answers, d)) ===
                'yes' && linked(state, d)
          );
      for (const d of closeTo) {
        effects.push({
          type: 'send',
          to: 'child',
          child: d,
          message: { op: 'close', req, forced: message.forced }
        });
      }
      const next: TreeState = {
        ...state,
        parts: {
          ...state.parts,
          [req]: {
            state: 'closing',
            forced: message.forced,
            asked: part?.asked ?? [],
            closeTo,
            answers: part?.answers ?? {}
          }
        }
      };
      return progress(next, effects);
    }
    case 'release': {
      if (part === undefined || part.state === 'closing') {
        return [state, NO_EFFECTS];
      }
      const effects: TreeEffect[] = [];
      if (part.state === 'asked' || part.state === 'accepted') {
        effects.push({ type: 'cancelAsk', req });
      }
      for (const d of part.asked) {
        if (linked(state, d)) {
          effects.push({
            type: 'send',
            to: 'child',
            child: d,
            message: { op: 'release', req }
          });
        }
      }
      const parts = { ...state.parts };
      delete parts[req];
      return [{ ...state, parts }, effects];
    }
    default:
      return [state, NO_EFFECTS];
  }
}

/** DeliverUp: a message from a child. */
function onFromChild(
  state: TreeState,
  child: ChildKey,
  message: TreeMessage
): TreeStepResult {
  if (!linked(state, child)) return [state, NO_EFFECTS];
  const req = message.req;
  const request = entry(state.own, req);
  const origin = request?.target === child;
  switch (message.op) {
    case 'yes': {
      if (origin) {
        if (request.phase !== 'asking') return [state, NO_EFFECTS];
        return [
          {
            ...state,
            own: { ...state.own, [req]: { ...request, phase: 'closing' } }
          },
          [
            {
              type: 'send',
              to: 'child',
              child: child,
              message: { op: 'close', req, forced: false }
            }
          ]
        ];
      }
      return answer(state, req, child, 'yes');
    }
    case 'no': {
      if (origin) {
        if (request.phase !== 'asking') return [state, NO_EFFECTS];
        const own = { ...state.own };
        delete own[req];
        return [
          { ...state, own },
          [
            {
              type: 'send',
              to: 'child',
              child: child,
              message: { op: 'release', req }
            },
            {
              type: 'settle',
              req,
              result: { closed: false, reason: 'refused' }
            }
          ]
        ];
      }
      return answer(state, req, child, 'no');
    }
    case 'closed': {
      const effects: TreeEffect[] = [{ type: 'dropChild', child }];
      const own: Record<RequestId, OwnRequest> = {};
      for (const [id, r] of Object.entries(state.own)) {
        if (r.target === child && r.phase !== 'done') {
          if (r.forced && r.phase === 'closing') {
            effects.push({
              type: 'clearTimer',
              timer: { kind: 'forcedGiveUp', req: id }
            });
          }
          effects.push({ type: 'settle', req: id, result: { closed: true } });
          continue;
        }
        // The window is gone for good: nothing left to doom.
        if (r.target === child) continue;
        put(own, id, r);
      }
      const link = entry(state.children, child);
      const next: TreeState = {
        ...state,
        own,
        children:
          link === undefined
            ? state.children
            : { ...state.children, [child]: { ...link, linked: false } }
      };
      return progress(next, effects);
    }
    default:
      return [state, NO_EFFECTS];
  }
}

/** A child's answer to a request this window passed down. */
function answer(
  state: TreeState,
  req: RequestId,
  child: ChildKey,
  value: 'yes' | 'no'
): TreeStepResult {
  const part = entry(state.parts, req);
  if (
    part === undefined ||
    (part.state !== 'asked' && part.state !== 'accepted')
  ) {
    return [state, NO_EFFECTS];
  }
  const recorded: Part = {
    ...part,
    answers: { ...part.answers, [child]: value }
  };
  if (value === 'no') {
    const effects: TreeEffect[] = [];
    if (part.state === 'asked') effects.push({ type: 'cancelAsk', req });
    effects.push({ type: 'send', to: 'parent', message: { op: 'no', req } });
    return [
      {
        ...state,
        parts: { ...state.parts, [req]: { ...recorded, state: 'no' } }
      },
      effects
    ];
  }
  return progress({ ...state, parts: { ...state.parts, [req]: recorded } }, []);
}

/** Decide: this window's own answer (its handler, or its timeout). */
function onDecide(
  state: TreeState,
  req: RequestId,
  yes: boolean
): TreeStepResult {
  const part = entry(state.parts, req);
  if (part?.state !== 'asked') return [state, NO_EFFECTS];
  if (!yes) {
    return [
      { ...state, parts: { ...state.parts, [req]: { ...part, state: 'no' } } },
      [{ type: 'send', to: 'parent', message: { op: 'no', req } }]
    ];
  }
  return progress(
    {
      ...state,
      parts: { ...state.parts, [req]: { ...part, state: 'accepted' } }
    },
    []
  );
}

/**
 * What the model does as soon as it can: AnswerYes (this window and every
 * child it asked agree; a child that is gone or disconnected counts as yes,
 * T3) and the decision to close leaves first (CloseLeaf, T9).
 */
function progress(state: TreeState, effects: TreeEffect[]): TreeStepResult {
  let parts = state.parts;
  let report = state.closing.report;
  for (const [req, part] of Object.entries(state.parts)) {
    if (part.state === 'accepted') {
      const ready = part.asked.every(
        (d) => entry(part.answers, d) === 'yes' || !linked(state, d)
      );
      if (ready) {
        parts = { ...parts, [req]: { ...part, state: 'yes' } };
        effects.push({
          type: 'send',
          to: 'parent',
          message: { op: 'yes', req }
        });
      }
    } else if (part.state === 'closing' && !report.includes(req)) {
      if (part.closeTo.every((d) => !linked(state, d))) {
        report = [...report, req];
        effects.push({ type: 'closeSelf', report: req });
      }
    }
  }
  return [{ ...state, parts, closing: { ...state.closing, report } }, effects];
}
