import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from '../contract';
import { IwpcClosingError, IwpcDisposedError } from '../errors';
import { createIwpc } from '../iwpc';
import type { Iwpc, IwpcOptions, OpenOptions } from '../iwpc';
import type { Peer } from '../peer';
import { windowPair } from '../test-helpers/windows';
import { World, asWindow } from '../test-helpers/world';
import type { FakeWindow } from '../test-helpers/world';
import { LOCK_GRACE } from './lock';
import { parseWire, requestId } from './shell';
import type { CloseRequest } from './types';

/**
 * The window tree's shell (`src/tree/shell.ts`): one `describe` per
 * obligation of `src/core/tree/README.md`, then the scenarios of #73 on
 * fake windows (`test-helpers/world.ts`). Real browsers:
 * `browser/tree.spec.ts`.
 */

const api = defineContract({
  ping: { result: v.literal('pong') },
  hang: { result: v.number() }
});
const serve = implement(api, {
  ping: () => 'pong' as const,
  hang: () => new Promise<number>(() => {})
});

const A = 'https://a.test';
const B = 'https://b.test';

/** What each fake page does: its options and the guard it answers with. */
interface PageSetup {
  options?: Omit<IwpcOptions, 'serve'>;
  /** `undefined`: no `parent()` call (a root, or a page that forgets). */
  parent?: boolean;
  origin?: string;
}

let world: World;
const instances = new Map<FakeWindow, Iwpc>();
const parents = new Map<FakeWindow, Promise<Peer<typeof api>>>();
/** The answer every window gives to a close request, by URL path. */
let answers: Record<string, boolean | (() => Promise<boolean>)>;

function registerPage(url: string, setup: PageSetup = {}): void {
  world.page(url, (w) => {
    const path = new URL(url).pathname;
    const iwpc = createIwpc(asWindow(w), {
      serve,
      onCloseRequest: () => {
        const answer = answers[path] ?? true;
        return typeof answer === 'function' ? answer() : answer;
      },
      ...setup.options
    });
    instances.set(w, iwpc);
    if (setup.parent === true) {
      const p = iwpc.parent({
        remote: api,
        ...(setup.origin === undefined ? {} : { origin: setup.origin })
      });
      p.catch(() => {});
      parents.set(w, p);
    }
  });
}

function of(w: FakeWindow): Iwpc {
  const iwpc = instances.get(w);
  if (iwpc === undefined) throw new Error('no page');
  return iwpc;
}

/** The window `open()` created last. */
function last(): FakeWindow {
  const w = world.windows.at(-1);
  if (w === undefined) throw new Error('no window');
  return w;
}

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

/** Runs timers until `promise` settles (at most `limit` ms of fake time). */
async function until<T>(promise: Promise<T>, limit = 30_000): Promise<T> {
  let done = false;
  promise.then(
    () => (done = true),
    () => (done = true)
  );
  for (let t = 0; t < limit && !done; t += 50) await settle(50);
  if (!done) throw new Error('did not settle');
  return promise;
}

async function open(
  from: FakeWindow,
  path: string,
  options: Partial<OpenOptions<typeof api>> = {}
): Promise<{ peer: Peer<typeof api>; window: FakeWindow }> {
  const opening = of(from).open(`${A}${path}`, { remote: api, ...options });
  const window = last();
  const peer = await until(opening);
  return { peer, window };
}

/** A fresh world with the usual pages; `locks`: it has Web Locks. */
function newWorld(locks = false): void {
  world = new World({ locks });
  instances.clear();
  parents.clear();
  answers = {};
  registerPage(`${A}/root`);
  registerPage(`${A}/child`, { parent: true });
  registerPage(`${A}/leaf`, { parent: true });
  registerPage(`${B}/child`, { parent: true, origin: A });
}

beforeEach(() => {
  vi.useFakeTimers();
  newWorld();
});

afterEach(() => {
  world.dispose();
  vi.useRealTimers();
});

/** root → middle → leaf, both bound. */
async function threeLevels(
  middleOptions: Partial<OpenOptions<typeof api>> = {}
) {
  const root = world.tab(`${A}/root`);
  const middle = await open(root, '/child', middleOptions);
  const leaf = await open(middle.window, '/leaf');
  return { root, middle, leaf };
}

describe('Obligation 1: edges follow the session', () => {
  it('a child joins on connect, leaves while it reloads and joins again with the same id', async () => {
    const root = world.tab(`${A}/root`);
    const changes: number[] = [];
    of(root).onChildrenChange((children) => changes.push(children.length));
    const { peer, window } = await open(root, '/child');
    const childId = of(window).windowId;
    expect(peer.windowId).toBe(childId);
    expect(of(root).children.map((c) => c.windowId)).toEqual([childId]);
    expect(of(window).path).toEqual([of(root).windowId, childId]);
    window.reload();
    await settle(500);
    expect(of(window).windowId).toBe(childId);
    expect(of(root).children.map((c) => c.windowId)).toEqual([childId]);
    expect(changes).toEqual([1, 0, 1]);
  });
});

describe('Obligation 2: messages follow the session', () => {
  it('`$/tree` messages go out on the current session only, and none while it is down', async () => {
    vi.useRealTimers();
    const pair = windowPair({ holdHandshake: true });
    const pump = (): void => {
      while (pair.toParent.length > 0) pair.deliverToParent();
      while (pair.toChild.length > 0) pair.deliverToChild();
    };
    const sessions: boolean[] = [];
    pair.parent.tree.listen({
      session: (up) => sessions.push(up),
      message: () => true
    });
    const first: unknown[] = [];
    pair.child.tree.listen({
      session: () => {},
      message: (p) => first.push(p) > 0
    });
    await vi.waitFor(() => {
      pump();
      expect(sessions).toEqual([true]);
    });
    pair.parent.tree.send({ n: 1 });
    await vi.waitFor(() => expect(first).toEqual([{ n: 1 }]));
    const next = pair.reload();
    const second: unknown[] = [];
    next.tree.listen({
      session: () => {},
      message: (p) => second.push(p) > 0
    });
    await vi.waitFor(() => expect(sessions).toEqual([true, false]));
    // Down: dropped, not queued for the next session.
    pair.parent.tree.send({ n: 2 });
    await vi.waitFor(() => {
      pump();
      expect(sessions).toEqual([true, false, true]);
    });
    pair.parent.tree.send({ n: 3 });
    await vi.waitFor(() => expect(second).toEqual([{ n: 3 }]));
    expect(first).toEqual([{ n: 1 }]);
  });
});

describe('Obligation 3: closing is the last word', () => {
  it('a child reports `closed`, then ends its page and closes its window', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    const child = of(window);
    const result = peer.closeWindow();
    await settle();
    expect(await until(result)).toEqual({ closed: true });
    expect(window.closed).toBe(true);
    await expect(until(child.parent({ remote: api }))).rejects.toBeInstanceOf(
      IwpcDisposedError
    );
    expect(peer.state).toBe('closed');
  });

  it('an iframe, which cannot close itself, is removed by its parent', async () => {
    const root = world.tab(`${A}/root`);
    const frame = root.frame(`${A}/child`);
    const peer = await until(
      of(root).attach(asWindow(frame as never), {
        remote: api,
        lifetime: 'bound'
      })
    );
    await settle();
    expect(root.frameElements).toHaveLength(1);
    expect(await until(peer.closeWindow())).toEqual({ closed: true });
    expect(root.frameElements).toHaveLength(0);
  });
});

describe('Obligation 4: the next page resumes the edge', () => {
  it('a bound child that reloaded is still bound: its parent ending closes it', async () => {
    const { root, middle } = await threeLevels();
    middle.window.reload();
    await settle(500);
    expect(of(middle.window).path).toHaveLength(2);
    root.closeFromOutside();
    await settle(500);
    expect(middle.window.closed).toBe(true);
  });

  it('a bound child whose next page does not call parent() closes after adoptTimeout', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { adoptTimeout: 1_000 });
    registerPage(`${A}/child`, { parent: false });
    window.reload();
    await settle(900);
    expect(window.closed).toBe(false);
    await settle(200);
    expect(window.closed).toBe(true);
  });
});

describe('Obligation 4 and the back/forward cache', () => {
  // A page restored from the cache is the next page of its tab: its edge
  // waits for the parent's `link` (adopt timer), the parent re-links it.
  it('a bound child that froze and came back is linked again, not closed', async () => {
    const { root, middle } = await threeLevels();
    middle.window.freeze();
    await settle(100);
    middle.window.thaw();
    await settle(2_000);
    expect(middle.window.closed).toBe(false);
    expect(of(middle.window).path).toHaveLength(2);
    expect(of(root).children).toHaveLength(1);
    // Still bound: its parent ending closes it.
    root.closeFromOutside();
    await settle(500);
    expect(middle.window.closed).toBe(true);
  });

  it('a bound child whose parent ended while it was frozen: it sees the opener closed', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    window.freeze();
    root.crash();
    await settle(100);
    window.thaw();
    await settle(500);
    expect(window.closed).toBe(true);
  });
});

describe('Obligation 5: the goodbye is honest', () => {
  it('dispose() says gone: a kept child closes at once', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { onParentReload: 'keep' });
    of(root).dispose();
    await settle();
    expect(window.closed).toBe(true);
  });

  it('pagehide says ending: a kept child waits for the next page', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { onParentReload: 'keep' });
    root.reload();
    await settle(1_000);
    expect(window.closed).toBe(false);
  });
});

describe('Obligation 6: timers', () => {
  it('a kept bound child closes when the next page does not adopt it in time', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', {
      onParentReload: 'keep',
      adoptTimeout: 3_000
    });
    root.reload();
    await settle(2_900);
    expect(window.closed).toBe(false);
    await settle(200);
    expect(window.closed).toBe(true);
  });

  it('a kept detached child becomes a root instead', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', {
      onParentReload: 'keep',
      lifetime: 'detached',
      adoptTimeout: 3_000
    });
    root.reload();
    await settle(3_100);
    expect(window.closed).toBe(false);
    expect(of(window).path).toEqual([of(window).windowId]);
  });

  it('a forced close whose target reloads and never comes back settles after its adoptTimeout', async () => {
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${A}/child`, {
      remote: api,
      noopener: true,
      adoptTimeout: 2_000
    });
    const window = last();
    const peer = await until(opening);
    // The next page of the child never connects.
    registerPage(`${A}/child`, { parent: false });
    const result = peer.closeWindow({ force: true });
    window.reload();
    let settled = false;
    void result.then(() => (settled = true));
    await settle(1_500);
    expect(settled).toBe(false);
    expect(await until(result)).toEqual({ closed: true });
  });
});

describe('Obligation 7: held windows open nothing', () => {
  it('open() rejects with IwpcClosingError while the window is being asked', async () => {
    const root = world.tab(`${A}/root`);
    let answer: (yes: boolean) => void = () => {};
    answers['/child'] = () =>
      new Promise<boolean>((resolve) => {
        answer = resolve;
      });
    const { peer, window } = await open(root, '/child');
    const result = peer.closeWindow();
    await settle();
    await expect(
      until(of(window).open(`${A}/leaf`, { remote: api }))
    ).rejects.toBeInstanceOf(IwpcClosingError);
    answer(false);
    await settle();
    expect(await until(result)).toMatchObject({
      closed: false,
      reason: 'refused'
    });
    const leaf = await open(window, '/leaf');
    expect(leaf.peer.state).toBe('connected');
  });
});

describe('Obligation 8: request ids', () => {
  it('are prefixed with the window id and are not array indices', () => {
    const a = requestId('w1', 1);
    const b = requestId('w2', 1);
    expect(a).not.toBe(b);
    for (const id of [a, b, requestId('0', 0)]) {
      expect(String(Number.parseInt(id, 10)) === id).toBe(false);
    }
    // Insertion order survives in an object keyed by them.
    const order: Record<string, number> = {};
    order[requestId('9', 2)] = 1;
    order[requestId('1', 1)] = 2;
    expect(Object.keys(order)).toEqual(['9:2', '1:1']);
  });
});

describe('Obligation 9: a child that reported closed is dropped', () => {
  it('a call pending on a child that closes for a request is rejected', async () => {
    const root = world.tab(`${A}/root`);
    const { peer } = await open(root, '/child');
    const call = peer.call.hang();
    call.catch(() => {});
    await settle();
    expect(await until(peer.closeWindow())).toEqual({ closed: true });
    await expect(until(call)).rejects.toThrow();
    expect(peer.state).toBe('closed');
    expect(of(root).children).toEqual([]);
  });
});

describe('Obligation 1 and Web Locks (layer 2)', () => {
  beforeEach(() => {
    world.dispose();
    newWorld(true);
  });

  async function noopenerChild(
    from: FakeWindow
  ): Promise<{ peer: Peer<typeof api>; window: FakeWindow }> {
    const opening = of(from).open(`${A}/child`, {
      remote: api,
      noopener: true
    });
    await settle();
    const window = last();
    return { peer: await until(opening), window };
  }

  it('a noopener child notices its parent died silently, by its lock, and closes', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await noopenerChild(root);
    // No goodbye (a crash, or the post WebKit loses), and no heartbeat.
    root.crash();
    await settle(LOCK_GRACE + 100);
    expect(window.closed).toBe(true);
  });

  it('without Web Locks the same child notices nothing (the fallback is the heartbeat)', async () => {
    world.dispose();
    newWorld(false);
    const root = world.tab(`${A}/root`);
    const { window } = await noopenerChild(root);
    root.crash();
    await settle(LOCK_GRACE + 1_000);
    expect(window.closed).toBe(false);
  });

  it('a parent notices a noopener child died silently, by its lock', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await noopenerChild(root);
    const pending = peer.call.hang();
    pending.catch(() => {});
    window.crash();
    await settle(LOCK_GRACE + 100);
    expect(of(root).children).toEqual([]);
    await expect(pending).rejects.toThrow();
  });

  it('a reload is noticed too, and the child joins again with the same id', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await noopenerChild(root);
    const id = of(window).windowId;
    window.reload();
    await settle(500);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
    expect(await until(peer.call.ping())).toBe('pong');
  });

  it("a cross-origin child does not wait for its parent's lock: it cannot see it held", async () => {
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${B}/child`, { remote: api });
    await settle();
    const window = last();
    const peer = await until(opening);
    // Waiting for a name its own lock manager does not hold would be
    // granted at once and end the session for nothing.
    await settle(LOCK_GRACE + 1_000);
    expect(peer.state).toBe('connected');
    expect(window.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toEqual([
      of(window).windowId
    ]);
  });

  it('a page in the back/forward cache lets its lock go and is linked again on return', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await noopenerChild(root);
    window.freeze();
    await settle(LOCK_GRACE + 100);
    expect(window.closed).toBe(false);
    window.thaw();
    await settle(500);
    expect(window.closed).toBe(false);
    expect(await until(peer.call.ping())).toBe('pong');
  });
});

describe('the window tree (#73)', () => {
  it('closing the root closes the bound tree', async () => {
    const { root, middle, leaf } = await threeLevels();
    root.closeFromOutside();
    await settle(500);
    expect(middle.window.closed).toBe(true);
    expect(leaf.window.closed).toBe(true);
  });

  it('a root reload closes the tree under policy close, keeps it under keep', async () => {
    const { root, middle, leaf } = await threeLevels();
    root.reload();
    await settle(500);
    expect(middle.window.closed).toBe(true);
    expect(leaf.window.closed).toBe(true);

    const root2 = world.tab(`${A}/root`);
    const kept = await open(root2, '/child', { onParentReload: 'keep' });
    const keptLeaf = await open(kept.window, '/leaf');
    const id = of(kept.window).windowId;
    root2.reload();
    await settle(200);
    expect(of(root2).keptWindows).toEqual([
      { windowId: id, lifetime: 'bound', url: `${A}/child` }
    ]);
    const adopted = await until(of(root2).adopt(id, { remote: api }));
    await settle();
    expect(adopted.windowId).toBe(id);
    expect(await until(adopted.call.ping())).toBe('pong');
    expect(kept.window.closed).toBe(false);
    expect(keptLeaf.window.closed).toBe(false);
    expect(of(kept.window).path).toEqual([of(root2).windowId, id]);
    // Still bound to the new page.
    root2.closeFromOutside();
    await settle(500);
    expect(kept.window.closed).toBe(true);
    expect(keptLeaf.window.closed).toBe(true);
  });

  it('a middle window that closes takes its bound children; the root keeps working', async () => {
    const { root, middle, leaf } = await threeLevels();
    const result = middle.peer.closeWindow();
    await settle();
    expect(await until(result)).toEqual({ closed: true });
    expect(leaf.window.closed).toBe(true);
    expect(middle.window.closed).toBe(true);
    expect(root.closed).toBe(false);
  });

  it('a middle window that dies silently: its bound child closes, its parent drops it', async () => {
    const { root, middle, leaf } = await threeLevels();
    middle.window.crash();
    await settle(1_000);
    expect(leaf.window.closed).toBe(true);
    expect(of(root).children).toEqual([]);
  });

  it('a refusal closes nothing and names the window that refused', async () => {
    const { middle, leaf } = await threeLevels();
    answers['/leaf'] = false;
    const requests: CloseRequest[] = [];
    of(middle.window).addCloseGuard((request) => {
      requests.push(request);
      return true;
    });
    const result = await until(middle.peer.closeWindow());
    expect(result).toEqual({
      closed: false,
      reason: 'refused',
      by: of(leaf.window).path
    });
    expect(middle.window.closed).toBe(false);
    expect(leaf.window.closed).toBe(false);
    expect(requests[0]?.from).toEqual(of(middle.window).path.slice(0, 1));
  });

  it('no answer within the timeout is a refusal', async () => {
    const { middle, leaf } = await threeLevels();
    answers['/leaf'] = () => new Promise<boolean>(() => {});
    const result = middle.peer.closeWindow({ timeout: 1_000 });
    await settle(1_100);
    expect(await until(result)).toMatchObject({
      closed: false,
      reason: 'refused'
    });
    expect(leaf.window.closed).toBe(false);
  });

  it('a forced close asks nothing and closes the closing set', async () => {
    const { middle, leaf } = await threeLevels();
    answers['/child'] = false;
    answers['/leaf'] = false;
    const result = middle.peer.closeWindow({ force: true });
    await settle();
    expect(await until(result)).toEqual({ closed: true });
    expect(middle.window.closed).toBe(true);
    expect(leaf.window.closed).toBe(true);
  });

  it('a forced close follows the window to its new page', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    window.reload();
    // Forced while the child is between pages: the new page is told.
    const result = peer.closeWindow({ force: true });
    await settle(500);
    expect(await until(result)).toEqual({ closed: true });
    expect(window.closed).toBe(true);
  });

  it('a detached child outlives its parent and becomes a root', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { lifetime: 'detached' });
    const leaf = await open(window, '/leaf');
    root.closeFromOutside();
    await settle(500);
    expect(window.closed).toBe(false);
    expect(of(window).path).toEqual([of(window).windowId]);
    expect(leaf.window.closed).toBe(false);
    expect(of(leaf.window).path).toEqual([
      of(window).windowId,
      of(leaf.window).windowId
    ]);
  });

  it('closeWindow() on a window closes it through its parent, or as a root on its own', async () => {
    const { root, middle, leaf } = await threeLevels();
    expect(await until(of(leaf.window).closeWindow())).toEqual({
      closed: true
    });
    expect(leaf.window.closed).toBe(true);
    expect(middle.window.closed).toBe(false);
    // A root asks its own closing set; a user's tab is disposed but stays.
    const r = of(root).closeWindow();
    await settle();
    expect(await until(r)).toEqual({ closed: true });
    expect(middle.window.closed).toBe(true);
  });

  it('a noopener child joins the tree and is adopted after a keep reload', async () => {
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${A}/child`, {
      remote: api,
      noopener: true,
      onParentReload: 'keep'
    });
    await settle();
    const window = last();
    const peer = await until(opening);
    const id = of(window).windowId;
    expect(peer.windowId).toBe(id);
    root.reload();
    await settle(200);
    const adopted = await until(of(root).adopt(id, { remote: api }));
    expect(adopted.windowId).toBe(id);
    expect(window.closed).toBe(false);
  });

  it('a cross-origin child joins the tree', async () => {
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${B}/child`, { remote: api });
    await settle();
    const window = last();
    const peer = await until(opening);
    expect(peer.windowId).toBe(of(window).windowId);
    expect(await until(peer.closeWindow())).toEqual({ closed: true });
    expect(window.closed).toBe(true);
  });

  it('tree() reports the subtree', async () => {
    const { root, middle, leaf } = await threeLevels();
    const snapshot = of(root).tree();
    await settle();
    expect(await until(snapshot)).toEqual({
      windowId: of(root).windowId,
      lifetime: 'root',
      state: 'connected',
      children: [
        {
          windowId: of(middle.window).windowId,
          lifetime: 'bound',
          state: 'connected',
          children: [
            {
              windowId: of(leaf.window).windowId,
              lifetime: 'bound',
              state: 'connected',
              children: []
            }
          ]
        }
      ]
    });
  });

  it('peers not from open()/attach() cannot close windows', async () => {
    const { middle } = await threeLevels();
    const toParent = await until(
      parents.get(middle.window) ?? Promise.reject(new Error('none'))
    );
    await expect(until(toParent?.closeWindow())).rejects.toBeInstanceOf(
      TypeError
    );
  });

  it('a malformed `$/tree`, or one to a peer outside the tree, is reported (#82, finding 21)', async () => {
    vi.useRealTimers();
    const pair = windowPair({ holdHandshake: true });
    const reasons = (errors: readonly { reason: string }[]) =>
      errors.map((e) => e.reason);
    const pump = (): void => {
      while (pair.toParent.length > 0) pair.deliverToParent();
      while (pair.toChild.length > 0) pair.deliverToChild();
    };
    let up = false;
    pair.child.tree.listen({
      session: (u) => (up = u),
      message: (p) => parseWire(p) !== undefined
    });
    await vi.waitFor(() => {
      pump();
      expect(up).toBe(true);
    });
    pair.parent.tree.send({ op: 'nope' });
    await vi.waitFor(() =>
      expect(reasons(pair.childErrors)).toEqual(['invalidTree'])
    );
    // The parent side has no tree listener: a `$/tree` to it is reported too.
    pair.child.tree.send({ op: 'hello', windowId: 'w' });
    await vi.waitFor(() =>
      expect(reasons(pair.parentErrors)).toEqual(['invalidTree'])
    );
  });

  it('parseWire reads only well-formed `$/tree` messages', () => {
    expect(parseWire(undefined)).toBeUndefined();
    expect(parseWire([1] as never)).toBeUndefined();
    expect(parseWire({ op: 'close', req: 'x' })).toBeUndefined();
    expect(parseWire({ op: 'ask', req: 1 } as never)).toBeUndefined();
    expect(
      parseWire({
        op: 'link',
        bound: true,
        policy: 'x',
        adoptTimeout: 1,
        path: []
      })
    ).toBeUndefined();
    expect(parseWire({ op: 'nope' })).toBeUndefined();
    expect(parseWire({ op: 'ask', req: 'r', from: ['a'], timeout: 5 })).toEqual(
      {
        op: 'ask',
        req: 'r',
        from: ['a'],
        timeout: 5
      }
    );
  });
});
