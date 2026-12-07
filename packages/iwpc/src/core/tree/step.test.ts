// @vitest-environment node
/**
 * Example tests for `treeStep`. The protocol is checked exhaustively in
 * `model/conformance.test.ts`; these show the rules on short scripts.
 */
import { describe, expect, test } from 'vitest';

import { initialTreeState, isHeld, resumedTreeState, treeStep } from './step';
import type { TreeEffect, TreeEvent, TreeMessage, TreeState } from './types';

function run(
  state: TreeState,
  ...events: TreeEvent[]
): [TreeState, TreeEffect[]] {
  let current = state;
  const all: TreeEffect[] = [];
  for (const event of events) {
    const [next, effects] = treeStep(current, event);
    current = next;
    all.push(...effects);
  }
  return [current, all];
}

const fromParent = (message: TreeMessage): TreeEvent => ({
  type: 'received',
  from: 'parent',
  message
});
const fromChild = (child: string, message: TreeMessage): TreeEvent => ({
  type: 'received',
  from: 'child',
  child,
  message
});
const sends = (effects: readonly TreeEffect[]) =>
  effects.filter((e) => e.type === 'send');

/** r with child a; a with bound child g; all connected. */
function tree(policy: 'close' | 'keep' = 'close') {
  const [r] = run(initialTreeState(), {
    type: 'childLinked',
    child: 'a',
    bound: true
  });
  const [a] = run(
    initialTreeState(),
    { type: 'parentLinked', bound: true, policy },
    { type: 'childLinked', child: 'g', bound: true }
  );
  const [g] = run(initialTreeState(), {
    type: 'parentLinked',
    bound: true,
    policy
  });
  return { r, a, g };
}

describe('close request (T3, T9)', () => {
  test('everyone agrees: the close runs leaves first and settles closed', () => {
    let { r, a, g } = tree();
    let fx: TreeEffect[];
    [r, fx] = run(r, {
      type: 'request',
      req: 'r:1',
      child: 'a',
      forced: false
    });
    expect(sends(fx)).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'ask', req: 'r:1' }
      }
    ]);
    [a, fx] = run(a, fromParent({ op: 'ask', req: 'r:1' }));
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'g',
        message: { op: 'ask', req: 'r:1' }
      },
      { type: 'askUser', req: 'r:1' }
    ]);
    expect(isHeld(a)).toBe(true);
    [g, fx] = run(g, fromParent({ op: 'ask', req: 'r:1' }), {
      type: 'decide',
      req: 'r:1',
      yes: true
    });
    expect(sends(fx)).toEqual([
      { type: 'send', to: 'parent', message: { op: 'yes', req: 'r:1' } }
    ]);
    // a agrees first and waits for g.
    [a, fx] = run(a, { type: 'decide', req: 'r:1', yes: true });
    expect(fx).toEqual([]);
    [a, fx] = run(a, fromChild('g', { op: 'yes', req: 'r:1' }));
    expect(fx).toEqual([
      { type: 'send', to: 'parent', message: { op: 'yes', req: 'r:1' } }
    ]);
    [r, fx] = run(r, fromChild('a', { op: 'yes', req: 'r:1' }));
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'close', req: 'r:1', forced: false }
      }
    ]);
    // a passes the close to g and waits for it to go first.
    [a, fx] = run(a, fromParent({ op: 'close', req: 'r:1', forced: false }));
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'g',
        message: { op: 'close', req: 'r:1', forced: false }
      }
    ]);
    [g, fx] = run(g, fromParent({ op: 'close', req: 'r:1', forced: false }));
    expect(fx).toEqual([{ type: 'closeSelf', report: 'r:1' }]);
    [a, fx] = run(a, fromChild('g', { op: 'closed', req: 'r:1' }));
    expect(fx).toEqual([
      { type: 'dropChild', child: 'g', closed: true },
      { type: 'closeSelf', report: 'r:1' }
    ]);
    [r, fx] = run(r, fromChild('a', { op: 'closed', req: 'r:1' }));
    expect(fx).toEqual([
      { type: 'dropChild', child: 'a', closed: true },
      { type: 'settle', req: 'r:1', result: { closed: true } }
    ]);
    expect(r.own).toEqual({});
  });

  test('a refusal below closes nothing and lets everyone go (T7)', () => {
    let { r, a } = tree();
    let fx: TreeEffect[];
    [r] = run(r, { type: 'request', req: 'r:1', child: 'a', forced: false });
    [a] = run(a, fromParent({ op: 'ask', req: 'r:1' }), {
      type: 'decide',
      req: 'r:1',
      yes: true
    });
    [a, fx] = run(a, fromChild('g', { op: 'no', req: 'r:1' }));
    expect(sends(fx)).toEqual([
      { type: 'send', to: 'parent', message: { op: 'no', req: 'r:1' } }
    ]);
    [r, fx] = run(r, fromChild('a', { op: 'no', req: 'r:1' }));
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'release', req: 'r:1' }
      },
      {
        type: 'settle',
        req: 'r:1',
        result: { closed: false, reason: 'refused' }
      }
    ]);
    [a, fx] = run(a, fromParent({ op: 'release', req: 'r:1' }));
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'g',
        message: { op: 'release', req: 'r:1' }
      }
    ]);
    expect(isHeld(a)).toBe(false);
    expect(a.parts).toEqual({});
  });

  test('a child that is gone counts as yes (T3)', () => {
    let { a } = tree();
    let fx: TreeEffect[];
    [a] = run(a, fromParent({ op: 'ask', req: 'r:1' }), {
      type: 'decide',
      req: 'r:1',
      yes: true
    });
    [a, fx] = run(a, { type: 'childEnded', child: 'g' });
    expect(fx).toEqual([
      { type: 'send', to: 'parent', message: { op: 'yes', req: 'r:1' } }
    ]);
    expect(a.parts['r:1']?.state).toBe('yes');
  });

  test('a request on a window whose page ended ends: gone, or reloaded when it reconnects first', () => {
    const { r } = tree();
    const [asked] = run(r, {
      type: 'request',
      req: 'r:1',
      child: 'a',
      forced: false
    });
    expect(run(asked, { type: 'childEnded', child: 'a' })[1]).toEqual([
      { type: 'settle', req: 'r:1', result: { closed: false, reason: 'gone' } }
    ]);
    expect(
      run(asked, { type: 'childLinked', child: 'a', bound: true })[1]
    ).toEqual([
      {
        type: 'settle',
        req: 'r:1',
        result: { closed: false, reason: 'reloaded' }
      }
    ]);
  });
});

describe('forced close follows the window (T11)', () => {
  test('the target reloads: it is told to close again, and the request waits for it', () => {
    let { r } = tree();
    let fx: TreeEffect[];
    [r, fx] = run(r, { type: 'request', req: 'r:1', child: 'a', forced: true });
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'close', req: 'r:1', forced: true }
      }
    ]);
    [r, fx] = run(r, { type: 'childEnded', child: 'a' });
    expect(fx).toEqual([
      { type: 'armTimer', timer: { kind: 'forcedGiveUp', req: 'r:1' } }
    ]);
    [r, fx] = run(r, { type: 'childLinked', child: 'a', bound: true });
    expect(fx).toEqual([
      { type: 'clearTimer', timer: { kind: 'forcedGiveUp', req: 'r:1' } },
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'close', req: 'r:1', forced: true }
      }
    ]);
  });

  test('the target does not come back: closed after the give-up, and told to close if it does', () => {
    let { r } = tree();
    let fx: TreeEffect[];
    [r] = run(
      r,
      { type: 'request', req: 'r:1', child: 'a', forced: true },
      { type: 'childEnded', child: 'a' }
    );
    [r, fx] = run(r, {
      type: 'timer',
      timer: { kind: 'forcedGiveUp', req: 'r:1' }
    });
    expect(fx).toEqual([
      { type: 'settle', req: 'r:1', result: { closed: true } }
    ]);
    [r, fx] = run(r, { type: 'childLinked', child: 'a', bound: true });
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'a',
        message: { op: 'close', req: 'r:1', forced: true }
      }
    ]);
  });

  test('a forced close goes to every bound child, asked or not', () => {
    const { a } = tree();
    const [next, fx] = run(
      a,
      fromParent({ op: 'close', req: 'r:1', forced: true })
    );
    expect(fx).toEqual([
      {
        type: 'send',
        to: 'child',
        child: 'g',
        message: { op: 'close', req: 'r:1', forced: true }
      }
    ]);
    expect(next.parts['r:1']).toMatchObject({
      state: 'closing',
      forced: true,
      closeTo: ['g']
    });
  });
});

describe('a parent page that ends (T1, T2)', () => {
  test('policy close: a bound child closes, an unbound one becomes a root', () => {
    const { g } = tree();
    expect(run(g, { type: 'parentEnded', goodbye: 'ending' })[1]).toEqual([
      { type: 'closeSelf', report: null }
    ]);
    const [unbound] = run(initialTreeState(), {
      type: 'parentLinked',
      bound: false,
      policy: 'close'
    });
    const [root, fx] = run(unbound, { type: 'parentEnded', goodbye: 'none' });
    expect(fx).toEqual([]);
    expect(root.parent?.status).toBe('none');
  });

  test('policy keep: wait for the same tab unless told it is gone', () => {
    const { g } = tree('keep');
    const [waiting, fx] = run(g, { type: 'parentEnded', goodbye: 'ending' });
    expect(fx).toEqual([{ type: 'armTimer', timer: { kind: 'adopt' } }]);
    expect(waiting.parent?.status).toBe('waiting');
    expect(
      run(waiting, { type: 'parentLinked', bound: true, policy: 'keep' })[1]
    ).toEqual([{ type: 'clearTimer', timer: { kind: 'adopt' } }]);
    expect(
      run(waiting, { type: 'timer', timer: { kind: 'adopt' } })[1]
    ).toEqual([{ type: 'closeSelf', report: null }]);
    expect(run(g, { type: 'parentEnded', goodbye: 'gone' })[1]).toEqual([
      { type: 'closeSelf', report: null }
    ]);
  });

  test('requests the old page passed down are let go, and the children told (T8)', () => {
    const { a } = tree();
    const [asked] = run(a, fromParent({ op: 'ask', req: 'r:1' }));
    const [next, fx] = run(asked, { type: 'parentEnded', goodbye: 'none' });
    expect(fx).toEqual([
      { type: 'cancelAsk', req: 'r:1' },
      {
        type: 'send',
        to: 'child',
        child: 'g',
        message: { op: 'release', req: 'r:1' }
      },
      { type: 'closeSelf', report: null }
    ]);
    expect(next.parts).toEqual({});
  });

  test('the next page resumes the edge as the last page left it', () => {
    expect(
      resumedTreeState({ status: 'up', bound: true, policy: 'keep' })
    ).toEqual([
      expect.objectContaining({
        parent: { status: 'waiting', bound: true, policy: 'keep' }
      }),
      [{ type: 'armTimer', timer: { kind: 'adopt' } }]
    ]);
    expect(
      resumedTreeState({ status: 'lost', bound: true, policy: 'close' })[1]
    ).toEqual([{ type: 'closeSelf', report: null }]);
    expect(
      resumedTreeState({ status: 'none', bound: false, policy: 'close' })[1]
    ).toEqual([]);
  });
});

test('a child that reconnects is told to close for forced requests first, then asked (T5)', () => {
  let { a } = tree();
  [a] = run(
    a,
    fromParent({ op: 'ask', req: 'r:1' }),
    { type: 'request', req: 'a:1', child: 'g', forced: true },
    { type: 'childEnded', child: 'g' }
  );
  const [, fx] = run(a, { type: 'childLinked', child: 'g', bound: true });
  expect(sends(fx)).toEqual([
    {
      type: 'send',
      to: 'child',
      child: 'g',
      message: { op: 'close', req: 'a:1', forced: true }
    },
    {
      type: 'send',
      to: 'child',
      child: 'g',
      message: { op: 'ask', req: 'r:1' }
    }
  ]);
});

test('events for an edge that is down change nothing', () => {
  const { r, g } = tree();
  const [lone] = run(r, { type: 'childEnded', child: 'a' });
  for (const event of [
    fromChild('a', { op: 'yes', req: 'x' }),
    { type: 'request', req: 'x', child: 'a', forced: false } as const,
    { type: 'childEnded', child: 'a' } as const
  ]) {
    expect(treeStep(lone, event)).toEqual([lone, []]);
  }
  const [orphan] = run(g, { type: 'parentEnded', goodbye: 'gone' });
  expect(treeStep(orphan, fromParent({ op: 'ask', req: 'x' }))).toEqual([
    orphan,
    []
  ]);
});

describe('ids that are Object.prototype names (#82, finding 21)', () => {
  test.each(['toString', 'constructor', '__proto__', 'hasOwnProperty'])(
    "request id '%s' runs the whole close, and so does a child with that key",
    (req) => {
      let [r] = run(initialTreeState(), {
        type: 'childLinked',
        child: req,
        bound: true
      });
      let [a] = run(initialTreeState(), {
        type: 'parentLinked',
        bound: true,
        policy: 'close'
      });
      let fx: TreeEffect[];
      [r, fx] = run(r, { type: 'request', req, child: req, forced: false });
      expect(sends(fx)).toEqual([
        {
          type: 'send',
          to: 'child',
          child: req,
          message: { op: 'ask', req }
        }
      ]);
      [a, fx] = run(a, fromParent({ op: 'ask', req }));
      expect(fx).toEqual([{ type: 'askUser', req }]);
      [a, fx] = run(a, { type: 'decide', req, yes: true });
      expect(sends(fx)).toEqual([
        { type: 'send', to: 'parent', message: { op: 'yes', req } }
      ]);
      [r, fx] = run(r, fromChild(req, { op: 'yes', req }));
      expect(sends(fx)).toEqual([
        {
          type: 'send',
          to: 'child',
          child: req,
          message: { op: 'close', req, forced: false }
        }
      ]);
      [a, fx] = run(a, fromParent({ op: 'close', req, forced: false }));
      expect(fx).toEqual([{ type: 'closeSelf', report: req }]);
      [r, fx] = run(r, fromChild(req, { op: 'closed', req }));
      expect(fx).toEqual([
        { type: 'dropChild', child: req, closed: true },
        { type: 'settle', req, result: { closed: true } }
      ]);
      expect(Object.keys(r.own)).toEqual([]);
    }
  );
});
