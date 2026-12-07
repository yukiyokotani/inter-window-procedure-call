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
import { LOCK_GRACE, WindowLock } from './lock';
import { TreeShell, parseWire, requestId } from './shell';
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
  /** The child's own heartbeat on its parent connection. */
  heartbeat?: { interval: number; timeout: number };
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
        ...(setup.origin === undefined ? {} : { origin: setup.origin }),
        ...(setup.heartbeat === undefined ? {} : { heartbeat: setup.heartbeat })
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
  it('dispose() with the page alive releases: a kept child becomes a root', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { onParentReload: 'keep' });
    of(root).dispose();
    await settle(30_000);
    expect(window.closed).toBe(false);
    const snapshot = of(window).tree();
    await settle();
    expect(await until(snapshot)).toMatchObject({ lifetime: 'root' });
  });

  it('the page closing says gone: a kept child closes at once', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { onParentReload: 'keep' });
    root.closeFromOutside();
    // The child's watch on its parent window sees it closed (it polls).
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('pagehide says ending: a kept child waits for the next page', async () => {
    const byes: unknown[] = [];
    world.tap((data) => {
      if (treeOp(data) === 'bye') {
        byes.push((data as { params: { gone?: unknown } }).params.gone);
      }
      return [data];
    });
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { onParentReload: 'keep' });
    root.reload();
    await settle(1_000);
    // The goodbye was sent, and said `ending` (not `gone`).
    expect(byes).toEqual([false]);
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
    expect(Object.keys(order).map((k) => k.split('.')[0])).toEqual([
      '9:2',
      '1:1'
    ]);
    expect(a.startsWith('w1:1.')).toBe(true);
    // Not predictable from the window id and counter alone.
    expect(requestId('w1', 1)).not.toBe(a);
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
    // A crashed page runs nothing; the fake one's channels would answer.
    world.tap(() => []);
    await settle(LOCK_GRACE + 100);
    // The lock's grant is the page's end, not a drop (T14): the edge ends
    // at once and waits for the tab's next page, as after a reload.
    expect(of(root).children).toEqual([]);
    expect(peer.state).toBe('reconnecting');
    // None comes: the adopt timeout closes it.
    await settle(10_000);
    expect(peer.state).toBe('closed');
    await expect(pending).rejects.toThrow();
  });

  it('a child whose session had dropped (E4) and then dies is ended by its lock, before the give-up', async () => {
    const HB = { interval: 1_000, timeout: 3_000 };
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${A}/hb`, {
      remote: api,
      noopener: true,
      heartbeat: HB
    });
    await settle();
    const window = last();
    const peer = await until(opening);
    let stalled = true;
    world.tap((data) => (stalled ? [] : [data]));
    await settle(4_000);
    // Hung, not ended: still listed.
    expect(peer.state).toBe('reconnecting');
    expect(of(root).children.map((c) => c.windowId)).toEqual([
      of(window).windowId
    ]);
    window.crash();
    await settle(LOCK_GRACE + 100);
    expect(of(root).children).toEqual([]);
    stalled = false;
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

/** A `$/tree` notification's op (for taps), or undefined. */
function treeOp(data: unknown): string | undefined {
  const message = data as { method?: unknown; params?: { op?: unknown } };
  return message.method === '$/tree' && typeof message.params?.op === 'string'
    ? message.params.op
    : undefined;
}

describe('release (T13): peer.close() lets the other window go', () => {
  it('the parent releases a bound child: it stays open as a root, and both sides drop the edge', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    const seen: number[] = [];
    of(root).onChildrenChange((children) => seen.push(children.length));
    expect(peer.lifetime).toBe('bound');
    peer.close();
    await settle();
    expect(seen).toEqual([0]);
    expect(of(root).children).toEqual([]);
    expect(peer.lifetime).toBeUndefined();
    expect(peer.windowId).toBeUndefined();
    expect(of(window).path).toEqual([of(window).windowId]);
    // Its former parent's end no longer reaches it.
    root.closeFromOutside();
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('a child that closes its parent peer detaches and becomes a root', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const parent = await until(parents.get(window)!);
    parent.close();
    await settle();
    expect(of(root).children).toEqual([]);
    expect(of(window).path).toEqual([of(window).windowId]);
    root.reload();
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('a release followed at once by the page ending: the release went first, the child stays', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    peer.close();
    root.reload();
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('the page ending (pagehide) is not a release: a bound child closes', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    root.reload();
    await settle(30_000);
    expect(window.closed).toBe(true);
  });

  it('a close request crossing the parent’s release resolves released; nothing closes', async () => {
    answers['/child'] = () => new Promise<boolean>(() => {});
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    const asked = peer.closeWindow();
    await settle();
    peer.close();
    expect(await until(asked)).toEqual({ closed: false, reason: 'released' });
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('a close request crossing the child’s own release resolves released', async () => {
    answers['/child'] = () => new Promise<boolean>(() => {});
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    const asked = peer.closeWindow();
    await settle();
    (await until(parents.get(window)!)).close();
    expect(await until(asked)).toEqual({ closed: false, reason: 'released' });
    expect(window.closed).toBe(false);
  });

  it('a child’s own closeWindow() pending when it releases its parent resolves released', async () => {
    // Its own guard decides its closing set: it has not answered yet.
    answers['/child'] = () => new Promise<boolean>(() => {});
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const own = of(window).closeWindow();
    await settle();
    (await until(parents.get(window)!)).close();
    expect(await until(own)).toEqual({ closed: false, reason: 'released' });
  });

  it('unlink goes before the goodbye on the wire', async () => {
    const ops: string[] = [];
    world.tap((data) => {
      const op = treeOp(data);
      if (op !== undefined) ops.push(op);
      else if ((data as { method?: unknown }).method === '$/bye')
        ops.push('$/bye');
      return [data];
    });
    const root = world.tab(`${A}/root`);
    const { peer } = await open(root, '/child');
    ops.length = 0;
    peer.close();
    await settle();
    expect(ops.indexOf('unlink')).toBeGreaterThanOrEqual(0);
    expect(ops.indexOf('unlink')).toBeLessThan(ops.indexOf('$/bye'));
  });
});

describe('session drops (E4): a hung page is not an ended page', () => {
  const HB = { interval: 1_000, timeout: 3_000 };
  beforeEach(() => {
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
  });

  /** Drops every session message while `stalled` is set. */
  function stall(): { stalled: boolean } {
    const state = { stalled: false };
    world.tap((data) => (state.stalled ? [] : [data]));
    return state;
  }

  it('a stall past the heartbeat: both sides recover, the child stays bound and listed, a request issued meanwhile resolves', async () => {
    answers['/hb'] = false;
    const net = stall();
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/hb', { heartbeat: HB });
    net.stalled = true;
    await settle(4_000);
    expect(peer.state).toBe('reconnecting');
    const asked = peer.closeWindow();
    await settle(1_000);
    net.stalled = false;
    const result = await until(asked);
    expect(result).toMatchObject({ closed: false, reason: 'refused' });
    await settle(2_000);
    expect(peer.state).toBe('connected');
    expect(window.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toEqual([
      of(window).windowId
    ]);
    expect(peer.lifetime).toBe('bound');
    expect(of(window).path).toEqual([of(root).windowId, of(window).windowId]);
    // Still bound: the parent's end closes it.
    root.closeFromOutside();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('a stall past the give-up time: the bound child closes, the parent reports it unreachable', async () => {
    const net = stall();
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/hb', {
      heartbeat: HB,
      adoptTimeout: 5_000
    });
    net.stalled = true;
    await settle(4_000);
    const asked = peer.closeWindow();
    await settle(30_000);
    expect(await until(asked)).toMatchObject({ closed: false });
    expect(of(root).children).toEqual([]);
    expect(window.closed).toBe(true);
  });
});

describe('duplicate delivery is idempotent', () => {
  it('a duplicated closeMe asks once and settles once', async () => {
    let guards = 0;
    answers['/child'] = () => {
      guards += 1;
      return Promise.resolve(true);
    };
    world.tap((data) => (treeOp(data) === 'closeMe' ? [data, data] : [data]));
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    expect(await until(of(window).closeWindow())).toEqual({ closed: true });
    expect(guards).toBe(1);
    expect(window.closed).toBe(true);
  });

  it('a duplicated ask asks the child once', async () => {
    let guards = 0;
    answers['/child'] = () => {
      guards += 1;
      return Promise.resolve(false);
    };
    world.tap((data) => (treeOp(data) === 'ask' ? [data, data] : [data]));
    const root = world.tab(`${A}/root`);
    const { peer } = await open(root, '/child');
    expect(await until(peer.closeWindow())).toMatchObject({
      closed: false,
      reason: 'refused'
    });
    expect(guards).toBe(1);
  });
});

describe('a hostile or broken $/tree peer', () => {
  let errors: string[];
  beforeEach(() => {
    errors = [];
    registerPage(`${A}/watched`, {
      options: { onProtocolError: (error) => errors.push(error.reason) }
    });
  });

  /** Rewrites the child's messages of `op` with `change`. */
  function rewrite(
    op: string,
    change: (params: Record<string, unknown>) => unknown
  ): void {
    world.tap((data) => {
      if (treeOp(data) !== op) return [data];
      const message = data as { params: Record<string, unknown> };
      return [{ ...message, params: change({ ...message.params }) }];
    });
  }

  it('an unknown op is reported and ignored', async () => {
    rewrite('hello', (p) => ({ ...p, op: 'bogus' }));
    const root = world.tab(`${A}/watched`);
    const opening = of(root).open(`${A}/child`, {
      remote: api,
      handshakeTimeout: 2_000
    });
    await expect(until(opening)).rejects.toThrow(
      /did not join the window tree/
    );
    expect(errors).toContain('invalidTree');
  });

  it('a child that sends a parent’s message (link) is reported; nothing changes', async () => {
    const root = world.tab(`${A}/watched`);
    const { window } = await open(root, '/child');
    rewrite('closeMe', (p) => ({ op: 'link', path: ['x'], page: p['id'] }));
    void of(window).closeWindow();
    await settle();
    expect(errors).toContain('invalidTree');
    expect(of(root).path).toEqual([of(root).windowId]);
  });

  it('a no for a request it was never asked about changes nothing (a late no is normal: ignored, not reported)', async () => {
    const root = world.tab(`${A}/watched`);
    const { window } = await open(root, '/child');
    rewrite('closeMe', () => ({
      op: 'no',
      req: 'never:1.x',
      by: ['someone-else']
    }));
    void of(window).closeWindow();
    await settle(5_000);
    expect(window.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toEqual([
      of(window).windowId
    ]);
    // The made-up refuser is not recorded for any later request.
    answers['/child'] = false;
    const { peer } = { peer: [...of(root).children][0]!.peer };
    expect(await until(peer.closeWindow())).toEqual({
      closed: false,
      reason: 'refused',
      by: [of(root).windowId, of(window).windowId]
    });
  });

  it('a hello that claims a sibling’s window id is refused', async () => {
    const root = world.tab(`${A}/watched`);
    const first = await open(root, '/child');
    const firstId = of(first.window).windowId;
    rewrite('hello', (p) => ({ ...p, windowId: firstId }));
    const opening = of(root).open(`${A}/leaf`, {
      remote: api,
      handshakeTimeout: 2_000
    });
    await expect(until(opening)).rejects.toThrow();
    expect(errors).toContain('invalidTree');
    expect(of(root).children.map((c) => c.windowId)).toEqual([firstId]);
  });
});

describe('#92 round 3: the shell', () => {
  it('work queued from inside a step runs in order after it, and one that throws does not strand the rest (finding 7)', async () => {
    const reported: unknown[] = [];
    vi.stubGlobal('reportError', (error: unknown) => reported.push(error));
    const host = world.tab(`${A}/plain`);
    const log: string[] = [];
    const shell: TreeShell = new TreeShell({
      host: asWindow(host),
      endPage: () => {},
      reconnectParent: () => {},
      onCloseRequest: () => {
        shell.whenIdle(() => log.push('first'));
        shell.whenIdle(() => {
          throw new Error('broken');
        });
        shell.whenIdle(() => {
          log.push('third');
          shell.whenIdle(() => log.push('fifth'));
        });
        shell.whenIdle(() => log.push('fourth'));
        log.push('in step');
        return false;
      }
    });
    await settle();
    void shell.closeWindow();
    await settle(1_000);
    expect(log).toEqual(['in step', 'first', 'third', 'fourth', 'fifth']);
    expect(reported).toHaveLength(1);
    shell.dispose();
  });

  it('a child asking closeWindow() again and again: at most a few run at once, the rest are refused at once (finding 8)', async () => {
    let guards = 0;
    answers['/child'] = () => {
      guards += 1;
      return new Promise<boolean>(() => {});
    };
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const results = Array.from({ length: 12 }, () =>
      of(window).closeWindow({ timeout: 60_000 })
    );
    await settle();
    const refused = await Promise.race([
      Promise.all(results.slice(8)),
      settle(1_000).then(() => 'pending' as const)
    ]);
    expect(refused).toEqual(
      Array.from({ length: 4 }, () => ({
        closed: false,
        reason: 'refused',
        by: [of(root).windowId]
      }))
    );
    expect(guards).toBeLessThanOrEqual(8);
  });

  it('a child-chosen closeWindow() timeout is capped (finding 8)', () => {
    const wire = parseWire({
      op: 'closeMe',
      id: 'x',
      force: false,
      timeout: 2_000_000_000
    } as never);
    expect(wire).toMatchObject({ op: 'closeMe', timeout: 300_000 });
  });

  it('a hello with the id of a kept window not adopted yet is refused; adopt() takes it (finding 9)', async () => {
    const errors: string[] = [];
    registerPage(`${A}/watched`, {
      options: { onProtocolError: (error) => errors.push(error.reason) }
    });
    const root = world.tab(`${A}/watched`);
    const kept = await open(root, '/child', {
      onParentReload: 'keep',
      noopener: true
    });
    const keptId = of(kept.window).windowId;
    root.reload();
    await settle();
    expect(of(root).keptWindows.map((k) => k.windowId)).toEqual([keptId]);
    // Another child says hello with the kept window's id.
    world.tap((data) => {
      if (treeOp(data) !== 'hello') return [data];
      const message = data as { params: Record<string, unknown> };
      if (message.params['windowId'] === keptId) return [data];
      return [{ ...message, params: { ...message.params, windowId: keptId } }];
    });
    const opening = of(root).open(`${A}/leaf`, {
      remote: api,
      handshakeTimeout: 2_000
    });
    await expect(until(opening)).rejects.toThrow();
    expect(errors).toContain('invalidTree');
    world.tap(undefined);
    const adopted = await until(of(root).adopt(keptId, { remote: api }));
    expect(adopted.windowId).toBe(keptId);
  });

  it('a child that comes back to the same page after a drop is still watched by its parent’s lock (A1)', async () => {
    world.dispose();
    newWorld(true);
    const HB = { interval: 1_000, timeout: 3_000 };
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
    const net = { stalled: false };
    world.tap((data) => (net.stalled ? [] : [data]));
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/hb', {
      heartbeat: HB,
      noopener: true
    });
    await settle(1_000);
    net.stalled = true;
    await settle(4_000);
    net.stalled = false;
    await settle(5_000);
    expect(window.closed).toBe(false);
    expect(of(window).path).toEqual([of(root).windowId, of(window).windowId]);
    // The parent dies without a word: only its lock tells the child.
    root.crash();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('a child whose next page says hello only after the old page’s end was noticed is linked, not left listed and unlinked (A2)', async () => {
    world.dispose();
    newWorld(true);
    const HB = { interval: 1_000, timeout: 3_000 };
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
    const net = { stalled: false };
    world.tap((data) => (net.stalled ? [] : [data]));
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/hb', {
      heartbeat: HB,
      noopener: true
    });
    const id = of(window).windowId;
    await settle(1_000);
    net.stalled = true;
    await settle(4_000);
    // Another page waits for the child's window lock: the child's next
    // page counts as a copy only after the grace, and says hello late.
    const thief = world.tab(`${A}/plain`);
    new WindowLock(asWindow(thief)).hold(id, 60_000, () => {});
    await settle();
    window.crashReload();
    net.stalled = false;
    // Checked before the crashed page's own give-up would fire: the fake
    // world does not stop a crashed page's timers.
    await settle(2_500);
    const now = of(window).windowId;
    expect(now).not.toBe(id);
    expect(window.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toEqual([now]);
    expect(of(window).path).toEqual([of(root).windowId, now]);
    // Linked in the parent's state too: a close request reaches it.
    const peer = of(root).children[0]!.peer;
    const result = peer.closeWindow();
    await settle(1_000);
    expect(await result).toEqual({ closed: true });
    expect(window.closed).toBe(true);
  });

  it('a page lock granted after link went out is sent on its own; one taken away is replaced and sent (A4, A5)', async () => {
    world.dispose();
    newWorld(true);
    let first: string | undefined;
    world.tap((data) => {
      if (treeOp(data) !== 'link') return [data];
      const message = data as { params: Record<string, unknown> };
      // As if the parent's lock were granted only after its link went out.
      first ??= message.params['lock'] as string;
      const { lock: _, ...rest } = message.params;
      return [{ ...message, params: rest }];
    });
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { noopener: true });
    await settle(1_000);
    expect(first).toBeDefined();
    // Taken away: the parent takes a new lock and sends its name (`lock`).
    world.locksFor(A)!.steal(first!);
    await settle(1_000);
    // The parent dies without a word: only its new lock tells the child.
    root.crash();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });
});

describe('#92 final review: the window lock across the back/forward cache and copies', () => {
  beforeEach(() => {
    world.dispose();
    newWorld(true);
  });

  it('a parent lock granted while the child edge hung reaches the child at its hello (F5)', async () => {
    const root = world.tab(`${A}/root`);
    await open(root, '/child', { onParentReload: 'keep', noopener: true });
    await settle(1_000);
    // Back from the cache: the page lock is asked for again. The session
    // comes back and `link` goes out before the grant; the grant comes
    // while the edge waits for the child's `hello`.
    world.latency(10);
    world.locksFor(A)!.grantDelay = 50;
    const told: string[] = [];
    world.tap((data) => {
      const op = treeOp(data);
      if (op === 'link' || op === 'hello' || op === 'lock') {
        const lock = (data as { params: Record<string, unknown> }).params[
          'lock'
        ];
        told.push(`${op} ${lock === undefined ? '-' : 'name'}`);
      }
      return [data];
    });
    root.freeze();
    root.thaw();
    await settle(1_000);
    expect(told).toEqual(['link -', 'hello name', 'lock name']);
  });

  it('a hello that claims the parent’s own id or an ancestor’s is refused (F6)', async () => {
    const errors: string[] = [];
    registerPage(`${A}/watched`, {
      parent: true,
      options: { onProtocolError: (error) => errors.push(error.reason) }
    });
    const root = world.tab(`${A}/root`);
    const { window: mid } = await open(root, '/watched');
    await settle(1_000);
    for (const claimed of [of(mid).windowId, of(root).windowId]) {
      errors.length = 0;
      world.tap((data) => {
        if (treeOp(data) !== 'hello') return [data];
        const message = data as { params: Record<string, unknown> };
        return [
          { ...message, params: { ...message.params, windowId: claimed } }
        ];
      });
      const opening = of(mid).open(`${A}/leaf`, {
        remote: api,
        handshakeTimeout: 2_000
      });
      await expect(until(opening)).rejects.toThrow();
      world.tap(undefined);
      expect(errors).toContain('invalidTree');
      expect(of(mid).children).toEqual([]);
    }
  });

  it('a page hidden into the cache again before the lock answered claims it on its next return (F1)', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    await settle(1_000);
    const id = of(window).windowId;
    window.freeze();
    window.thaw();
    // No tick: the claim of the first return is still waiting.
    window.freeze();
    window.thaw();
    await settle(30_000);
    expect(window.closed).toBe(false);
    expect(of(window).windowId).toBe(id);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
    root.closeFromOutside();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('a page hidden into the cache before its first claim answered starts on its return (F1)', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    await settle(1_000);
    const id = of(window).windowId;
    window.reload();
    window.freeze();
    window.thaw();
    await settle(30_000);
    expect(window.closed).toBe(false);
    expect(of(window).windowId).toBe(id);
    expect(of(window).path).toEqual([of(root).windowId, id]);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
  });

  it('a page back from the cache whose window another page took meanwhile is a new root (shell #identified)', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { lifetime: 'detached' });
    await settle(1_000);
    const id = of(window).windowId;
    window.freeze();
    // Another page takes the window's lock while this one is frozen.
    const thief = world.tab(`${A}/plain`);
    new WindowLock(asWindow(thief)).hold(id, 60_000, () => {});
    await settle();
    window.thaw();
    await settle(5_000);
    expect(of(window).windowId).not.toBe(id);
    expect(of(window).path).toEqual([of(window).windowId]);
    expect(window.closed).toBe(false);
  });

  it('a copy shows neither the original’s id nor its kept windows while the lock is asked (F7)', async () => {
    const root = world.tab(`${A}/root`);
    await open(root, '/child', { onParentReload: 'keep', noopener: true });
    await settle(1_000);
    const id = of(root).windowId;
    expect(of(root).keptWindows).toHaveLength(0);
    // A popup of the root's own code: a copy of its storage, hand-over
    // included (the root left for a page without iwpc and came back).
    root.navigate(`${A}/plain`);
    const copy = root.duplicate();
    root.navigate(`${A}/root`);
    await settle();
    copy.navigate(`${A}/root`);
    expect(of(copy).windowId).not.toBe(id);
    expect(of(copy).keptWindows).toEqual([]);
    await settle(2_000);
    expect(of(copy).windowId).not.toBe(id);
    expect(of(copy).keptWindows).toEqual([]);
  });
});

describe('the join wait is bounded (#92 review, finding 8)', () => {
  it('a child that connects but never says hello: open() rejects after the handshake timeout', async () => {
    world.tap((data) => (treeOp(data) === 'hello' ? [] : [data]));
    const root = world.tab(`${A}/root`);
    const opening = of(root).open(`${A}/child`, {
      remote: api,
      handshakeTimeout: 2_000
    });
    opening.catch(() => {});
    await settle(1_900);
    let state = 'pending';
    opening.catch(() => (state = 'rejected'));
    await settle();
    expect(state).toBe('pending');
    await expect(until(opening)).rejects.toThrow(
      /did not join the window tree within 2000 ms/
    );
  });
});

describe('dispose() settles what is pending (#92 review, finding 2)', () => {
  it('tree() waiting on a child rejects with IwpcDisposedError', async () => {
    world.tap((data) => (treeOp(data) === 'reply' ? [] : [data]));
    const root = world.tab(`${A}/root`);
    await open(root, '/child');
    const snapshot = of(root).tree({ timeout: 60_000 });
    await settle();
    of(root).dispose();
    await expect(snapshot).rejects.toBeInstanceOf(IwpcDisposedError);
  });

  it('a root’s own closeWindow() waiting on its guard rejects with IwpcDisposedError', async () => {
    answers['/root'] = () => new Promise<boolean>(() => {});
    const root = world.tab(`${A}/root`);
    const own = of(root).closeWindow();
    await settle();
    of(root).dispose();
    await expect(own).rejects.toBeInstanceOf(IwpcDisposedError);
  });
});

describe('durations are checked (#92 review, finding 7)', () => {
  it.each([0, -1, Number.NaN])(
    'closeWindow({ timeout: %s }) rejects',
    async (timeout) => {
      const root = world.tab(`${A}/root`);
      const { peer } = await open(root, '/child');
      await expect(peer.closeWindow({ timeout })).rejects.toBeInstanceOf(
        RangeError
      );
      await expect(of(root).closeWindow({ timeout })).rejects.toBeInstanceOf(
        RangeError
      );
      await expect(of(root).tree({ timeout })).rejects.toBeInstanceOf(
        RangeError
      );
    }
  );

  it('closeRequestTimeout and adoptTimeout', async () => {
    const root = world.tab(`${A}/root`);
    expect(() =>
      createIwpc(asWindow(root), { closeRequestTimeout: 0 })
    ).toThrow(RangeError);
    const before = world.windows.length;
    await expect(
      of(root).open(`${A}/child`, { remote: api, adoptTimeout: -5 })
    ).rejects.toBeInstanceOf(RangeError);
    expect(world.windows.length).toBe(before);
  });

  it('Infinity waits as long as a timer can, not zero', async () => {
    answers['/child'] = () =>
      new Promise<boolean>((resolve) =>
        setTimeout(() => resolve(false), 5_000)
      );
    const root = world.tab(`${A}/root`);
    const { peer } = await open(root, '/child');
    const asked = peer.closeWindow({ timeout: Number.POSITIVE_INFINITY });
    await settle(4_000);
    let done = false;
    void asked.then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    expect(await until(asked)).toMatchObject({ reason: 'refused' });
  });
});

describe('attach() with policy keep (#92 review, finding 6)', () => {
  it('an iframe cannot be kept: TypeError', async () => {
    const root = world.tab(`${A}/root`);
    const frame = root.frame(`${A}/child`);
    await expect(
      of(root).attach(asWindow(frame as never), {
        remote: api,
        onParentReload: 'keep'
      })
    ).rejects.toBeInstanceOf(TypeError);
  });
});

describe('window identity (#92 review, finding 1)', () => {
  it('a popup, a noopener popup, an iframe, nested windows and a duplicated tab all have their own id', async () => {
    const root = world.tab(`${A}/root`);
    const popup = await open(root, '/child');
    const noopener = await open(root, '/child', { noopener: true });
    root.frame(`${A}/child`);
    const frame = last();
    popup.window.frame(`${A}/leaf`);
    const nestedFrame = last();
    const nestedPopup = await open(popup.window, '/leaf');
    const duplicate = root.duplicate();
    await settle();
    const ids = [
      root,
      popup.window,
      noopener.window,
      frame,
      nestedFrame,
      nestedPopup.window,
      duplicate
    ].map((w) => of(w).windowId);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('a reload keeps the tab’s id; an iframe and its parent share a storage area but not an id', async () => {
    const root = world.tab(`${A}/root`);
    const id = of(root).windowId;
    root.frame(`${A}/child`);
    const frame = last();
    expect(frame.sessionStorage).toBe(root.sessionStorage);
    expect(of(frame).windowId).not.toBe(id);
    root.reload();
    await settle();
    expect(of(root).windowId).toBe(id);
  });
});

describe('a forced close follows the window (T11)', () => {
  it('a forced close lost with the old page is carried out by the new page', async () => {
    answers['/child'] = false;
    let dropped = false;
    world.tap((data) => {
      if (!dropped && treeOp(data) === 'close') {
        dropped = true;
        return [];
      }
      return [data];
    });
    const root = world.tab(`${A}/root`);
    // noopener: the parent holds no reference to close it by.
    const { peer, window } = await open(root, '/child', { noopener: true });
    expect(window.pages).toBe(1);
    const result = peer.closeWindow({ force: true });
    await settle();
    expect(dropped).toBe(true);
    expect(window.closed).toBe(false);
    window.reload();
    expect(await until(result)).toEqual({ closed: true });
    expect(window.closed).toBe(true);
    expect(window.pages).toBe(2);
  });
});

describe('window identity without the hand-over (#92 round 2, findings 1, 5, 6)', () => {
  it('a child that crashes and is reloaded keeps its id and stays bound', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const id = of(window).windowId;
    window.crashReload();
    await settle(30_000);
    expect(window.closed).toBe(false);
    expect(of(window).windowId).toBe(id);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
    root.closeFromOutside();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('a tab the browser discarded and restored keeps its id', async () => {
    const root = world.tab(`${A}/root`);
    const id = of(root).windowId;
    root.crashReload(true);
    expect(of(root).windowId).toBe(id);
  });

  it('a parent that crashes and is reloaded keeps its id and its kept children', async () => {
    const HB = { interval: 1_000, timeout: 3_000 };
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
    const root = world.tab(`${A}/root`);
    const kept = await open(root, '/hb', {
      onParentReload: 'keep',
      heartbeat: HB
    });
    const rootId = of(root).windowId;
    const id = of(kept.window).windowId;
    root.crashReload();
    expect(of(root).windowId).toBe(rootId);
    expect(of(root).keptWindows.map((k) => k.windowId)).toEqual([id]);
    // The child notices the silence (heartbeat) and comes back.
    const adopted = await until(
      of(root).adopt(id, { remote: api, heartbeat: HB })
    );
    expect(adopted.windowId).toBe(id);
    await settle(30_000);
    expect(kept.window.closed).toBe(false);
    expect(of(kept.window).path).toEqual([rootId, id]);
  });

  for (const locks of [false, true]) {
    it(`with no storage at all, every page is a new id: the parent takes it as the next page of its child, which stays bound (${locks ? 'with' : 'without'} Web Locks)`, async () => {
      world.dispose();
      newWorld(locks);
      const root = world.tab(`${A}/root`);
      const { peer, window } = await open(root, '/child');
      const first = of(window).windowId;
      Object.defineProperty(window, 'sessionStorage', {
        get() {
          throw new Error('storage is disabled');
        }
      });
      window.reload();
      await settle(30_000);
      const second = of(window).windowId;
      expect(second).not.toBe(first);
      expect(second).not.toBe(of(root).windowId);
      expect(window.closed).toBe(false);
      expect(peer.windowId).toBe(second);
      expect(of(root).children.map((c) => c.windowId)).toEqual([second]);
      root.closeFromOutside();
      await settle(2_000);
      expect(window.closed).toBe(true);
    });
  }

  it('a hand-over left behind is taken by no copy, and by the window itself only while fresh', async () => {
    const root = world.tab(`${A}/root`);
    const id = of(root).windowId;
    // A page without iwpc: the hand-over stays in the tab's storage.
    root.navigate(`${A}/plain`);
    // That page opens a popup: a copy of the storage, hand-over included.
    root.open(`${A}/root`);
    const popup = last();
    await settle();
    expect(of(popup).windowId).not.toBe(id);
    // Back in time: the same window.
    root.navigate(`${A}/root`);
    expect(of(root).windowId).toBe(id);
    // Away for longer than anything waits: a new window.
    root.navigate(`${A}/plain`);
    await settle(60_000);
    root.navigate(`${A}/root`);
    expect(of(root).windowId).not.toBe(id);
  });

  it('a duplicated tab is a new window even with a fresh hand-over: the window lock is held by the original', async () => {
    world.dispose();
    newWorld(true);
    const root = world.tab(`${A}/root`);
    root.navigate(`${A}/plain`);
    const copy = root.duplicate();
    root.navigate(`${A}/root`);
    await settle();
    const id = of(root).windowId;
    copy.navigate(`${A}/root`);
    // The copy's id is provisional until the window lock answers (a grace).
    await settle(2_000);
    expect(of(copy).windowId).not.toBe(id);
    expect(of(root).windowId).toBe(id);
    copy.reload();
    await settle(2_000);
    expect(of(copy).windowId).not.toBe(id);
  });

  it('with the window lock, a reload and a page leaving the cache keep the id', async () => {
    world.dispose();
    newWorld(true);
    const root = world.tab(`${A}/root`);
    const id = of(root).windowId;
    await settle();
    root.reload();
    await settle();
    expect(of(root).windowId).toBe(id);
    root.freeze();
    root.thaw();
    await settle();
    expect(of(root).windowId).toBe(id);
    root.reload();
    await settle();
    expect(of(root).windowId).toBe(id);
  });

  it('a child that is a copy says hello only with its new id', async () => {
    world.dispose();
    newWorld(true);
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const id = of(window).windowId;
    await settle();
    // Another page claims the child's id while the child lives.
    const store = window.sessionStorage;
    const copy = world.tab(`${A}/plain`);
    copy.sessionStorage.setItem(
      'iwpc:tree:slot:top',
      JSON.stringify({ windowId: id, handoff: Date.now() })
    );
    copy.historyLength = 2;
    copy.navigate(`${A}/root`);
    await settle(2_000);
    expect(of(copy).windowId).not.toBe(id);
    expect(
      (
        JSON.parse(store.getItem('iwpc:tree:slot:top') ?? '{}') as {
          windowId?: string;
        }
      ).windowId
    ).toBe(id);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
  });

  it('React StrictMode (create, dispose, create) on a reloaded child: the second instance is the same window, still bound', async () => {
    world.page(`${A}/strict`, (w) => {
      if (w.pages >= 2) createIwpc(asWindow(w), { serve }).dispose();
      const iwpc = createIwpc(asWindow(w), { serve });
      instances.set(w, iwpc);
      iwpc.parent({ remote: api }).catch(() => {});
    });
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/strict');
    const id = of(window).windowId;
    window.reload();
    await settle(30_000);
    expect(of(window).windowId).toBe(id);
    expect(window.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
    root.closeFromOutside();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('two instances in one page share the id; the one that does not own the parent link does not overwrite it', async () => {
    const second = new Map<FakeWindow, Iwpc>();
    world.page(`${A}/two`, (w) => {
      const first = createIwpc(asWindow(w), { serve });
      instances.set(w, first);
      first.parent({ remote: api }).catch(() => {});
      second.set(w, createIwpc(asWindow(w), { serve }));
    });
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/two');
    const other = second.get(window)!;
    expect(other.windowId).toBe(of(window).windowId);
    // The second instance takes steps of its own.
    await until(other.open(`${A}/leaf`, { remote: api }));
    const stored = JSON.parse(
      window.sessionStorage.getItem(
        `iwpc:tree:window:${of(window).windowId}:parent`
      ) ?? 'null'
    ) as { link?: { status?: string } } | null;
    expect(stored?.link?.status).toBe('up');
    window.reload();
    await settle(30_000);
    expect(window.closed).toBe(false);
    root.closeFromOutside();
    await settle(2_000);
    expect(window.closed).toBe(true);
  });

  it('an iframe keeps its id across reloads; a new iframe in a removed one’s place, or one inserted before it, does not take it', async () => {
    const root = world.tab(`${A}/root`);
    root.frame(`${A}/child`);
    const first = last();
    const id = of(first).windowId;
    first.reload();
    expect(of(first).windowId).toBe(id);
    root.frameElements[0]!.remove();
    root.frame(`${A}/child`);
    const second = last();
    expect(of(second).windowId).not.toBe(id);
    const secondId = of(second).windowId;
    root.frameBefore(0, `${A}/child`);
    const inserted = last();
    expect(of(inserted).windowId).not.toBe(secondId);
    second.reload();
    expect(of(second).windowId).toBe(secondId);
    inserted.reload();
    expect(of(inserted).windowId).not.toBe(secondId);
  });

  it('a cross-origin iframe keeps its id across a reload; a new one in its place does not take it', async () => {
    const root = world.tab(`${A}/root`);
    root.frame(`${B}/child`);
    const first = last();
    const id = of(first).windowId;
    first.reload();
    expect(of(first).windowId).toBe(id);
    root.frameElements[0]!.remove();
    root.frame(`${B}/child`);
    expect(of(last()).windowId).not.toBe(id);
  });
});

/**
 * The decision table of `docs/DESIGN.md` ("Window identity"), one test per
 * row, each with and without Web Locks.
 */
describe('window identity: the decision table (#92 round 3)', () => {
  function row(name: string, test: (locks: boolean) => Promise<void>): void {
    for (const locks of [false, true]) {
      it(`${name} (${locks ? 'with' : 'without'} Web Locks)`, async () => {
        world.dispose();
        newWorld(locks);
        await test(locks);
      });
    }
  }

  const slot = (w: FakeWindow, place = 'top'): string | undefined =>
    (
      JSON.parse(
        w.sessionStorage.getItem(`iwpc:tree:slot:${place}`) ?? '{}'
      ) as {
        windowId?: string;
      }
    ).windowId;
  const storedParent = (w: FakeWindow, id: string): string | null =>
    w.sessionStorage.getItem(`iwpc:tree:window:${id}:parent`);

  /** `w` is a bound child of `root`: listed, and closed with it. */
  async function boundTo(root: FakeWindow, w: FakeWindow): Promise<void> {
    expect(w.closed).toBe(false);
    expect(of(root).children.map((c) => c.windowId)).toContain(of(w).windowId);
    root.closeFromOutside();
    await settle(2_000);
    expect(w.closed).toBe(true);
  }

  row('a reload: the id and the parent link are kept', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const id = of(window).windowId;
    window.reload();
    await settle(30_000);
    expect(of(window).windowId).toBe(id);
    await boundTo(root, window);
  });

  row(
    'a crash, or a discarded tab, then a reload: the id and the parent link are kept',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      window.crashReload();
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      window.crashReload(true);
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'a same-origin navigation: kept with iwpc on both pages, and over a page without it while the window is waited for',
    async () => {
      world.page(`${A}/other`, (w) => {
        const iwpc = createIwpc(asWindow(w), { serve });
        instances.set(w, iwpc);
        iwpc.parent({ remote: api }).catch(() => {});
      });
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      window.navigate(`${A}/other`);
      await settle(1_000);
      expect(of(window).windowId).toBe(id);
      window.navigate(`${A}/plain`);
      await settle(1_000);
      window.navigate(`${A}/child`);
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'a same-origin navigation over a page without iwpc for longer than anything waits: the link drops; the next page is a new window, linked again only by its own parent() call',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      window.navigate(`${A}/plain`);
      await settle(60_000);
      expect(of(root).children).toEqual([]);
      window.navigate(`${A}/child`);
      await settle(30_000);
      const now = of(window).windowId;
      expect(now).not.toBe(id);
      expect(window.closed).toBe(false);
      // The old link dropped while away (the parent listed nothing); the
      // page's own `parent()` call links it again, as a new child.
      expect(of(window).path).toEqual([of(root).windowId, now]);
      expect(of(root).children.map((c) => c.windowId)).toEqual([now]);
    }
  );

  row(
    'location.replace() in a popup with one history entry: the id and the parent link are kept',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      expect(window.historyLength).toBe(1);
      window.replace(`${A}/child`);
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'location.replace() in a one-entry popup whose opener is closed: a new id (stated limit)',
    async () => {
      const root = world.tab(`${A}/root`);
      root.open(`${A}/root`);
      const popup = last();
      await settle();
      const id = of(popup).windowId;
      root.closeFromOutside();
      popup.replace(`${A}/root`);
      await settle(2_000);
      expect(of(popup).windowId).not.toBe(id);
    }
  );

  row(
    'a popup with an opener, iwpc created at once, then reloaded: its own id is kept, the opener’s is not taken',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      expect(id).not.toBe(of(root).windowId);
      window.reload();
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'a popup with an opener whose iwpc is created only after a reload: a new id; the opener’s link is untouched',
    async () => {
      world.page(`${A}/lazy`, (w) => {
        if (w.pages < 2) return;
        const iwpc = createIwpc(asWindow(w), { serve });
        instances.set(w, iwpc);
      });
      const root = world.tab(`${A}/root`);
      const middle = await open(root, '/child');
      const middleId = of(middle.window).windowId;
      const before = storedParent(middle.window, middleId);
      expect(before).not.toBeNull();
      // The opener's own code opens it (`window.open`, `target=_blank rel=opener`).
      middle.window.open(`${A}/lazy`);
      const popup = last();
      await settle(500);
      popup.reload();
      await settle(2_000);
      expect(of(popup).windowId).not.toBe(middleId);
      expect(storedParent(middle.window, middleId)).toBe(before);
      // The opener closed meanwhile: the popup cannot ask it, and takes nothing.
      popup.reload();
      await settle(2_000);
      const popupId = of(popup).windowId;
      middle.window.closeFromOutside();
      await settle(2_000);
      popup.crashReload();
      await settle(2_000);
      expect(of(popup).windowId).not.toBe(middleId);
      expect(of(popup).windowId).not.toBe(popupId);
    }
  );

  row(
    'a noopener popup: its own id from the start, kept across a reload',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child', { noopener: true });
      const id = of(window).windowId;
      expect(id).not.toBe(of(root).windowId);
      window.reload();
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'a duplicated tab: a new id and no parent link; the original keeps both',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child', { lifetime: 'detached' });
      const id = of(window).windowId;
      const before = storedParent(window, id);
      const copy = window.duplicate();
      await settle(30_000);
      expect(of(copy).windowId).not.toBe(id);
      expect(of(copy).path).toEqual([of(copy).windowId]);
      expect(of(window).windowId).toBe(id);
      expect(storedParent(window, id)).toBe(before);
      expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
      copy.reload();
      await settle(2_000);
      expect(of(copy).windowId).not.toBe(id);
      expect(of(copy).path).toEqual([of(copy).windowId]);
    }
  );

  it('a duplicated tab that reports a reload has the stored evidence of a crash: the window lock, held by the original, makes it a new window', async () => {
    world.dispose();
    newWorld(true);
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { lifetime: 'detached' });
    const id = of(window).windowId;
    await settle(1_000);
    const copy = window.duplicate('reload');
    expect(of(copy).windowId).not.toBe(id);
    await settle(30_000);
    expect(of(copy).windowId).not.toBe(id);
    expect(of(copy).path).toEqual([of(copy).windowId]);
    expect(of(window).windowId).toBe(id);
    expect(of(window).path).toEqual([of(root).windowId, id]);
    expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
  });

  row(
    'a duplicated tab while the original is between pages: with Web Locks a new id; without, the same id (stated limit)',
    async (locks) => {
      const root = world.tab(`${A}/root`);
      const id = of(root).windowId;
      root.navigate(`${A}/plain`);
      const copy = root.duplicate();
      root.navigate(`${A}/root`);
      await settle();
      copy.navigate(`${A}/root`);
      await settle(2_000);
      expect(of(root).windowId).toBe(id);
      if (locks) expect(of(copy).windowId).not.toBe(id);
      else expect(of(copy).windowId).toBe(id);
    }
  );

  row(
    'a duplicated tab while the original is between pages, the copy loading iwpc first: the copy takes the id and the kept list, the parent keeps the original (stated limit)',
    async (locks) => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child', {
        lifetime: 'detached'
      });
      const id = of(window).windowId;
      const { window: kept } = await open(window, '/leaf', {
        onParentReload: 'keep',
        noopener: true
      });
      const keptId = of(kept).windowId;
      await settle(1_000);
      window.navigate(`${A}/plain`);
      const copy = window.duplicate();
      copy.navigate(`${A}/child`);
      await settle(2_000);
      window.navigate(`${A}/child`);
      await settle(30_000);
      // The copy came first: it takes the id and the kept list. The parent
      // reaches the original's window (its reference), not the copy: the
      // copy's link drops after the adopt timeout.
      expect(of(copy).windowId).toBe(id);
      expect(of(copy).path).toEqual([id]);
      expect(of(copy).keptWindows.map((k) => k.windowId)).toEqual([keptId]);
      const now = of(window).windowId;
      expect(of(window).path).toEqual([of(root).windowId, now]);
      expect(of(root).children.map((c) => c.windowId)).toEqual([now]);
      if (locks) {
        // The original's next page finds the window lock held: a new id,
        // which its parent takes as the next page of its child (T14).
        expect(now).not.toBe(id);
        expect(of(window).keptWindows).toEqual([]);
      } else {
        expect(now).toBe(id);
      }
      expect(copy.closed).toBe(false);
      expect(window.closed).toBe(false);
    }
  );

  row(
    'a child whose opener is cross-origin from the start: a crash reload or location.replace() takes a new id; the parent keeps it linked (T14, stated limit)',
    async () => {
      const root = world.tab(`${A}/root`);
      const opening = of(root).open(`${B}/child`, { remote: api });
      const window = last();
      await until(opening);
      const id = of(window).windowId;
      await settle(1_000);
      window.crashReload();
      await settle(30_000);
      const second = of(window).windowId;
      expect(second).not.toBe(id);
      expect(of(window).path).toEqual([of(root).windowId, second]);
      expect(of(root).children.map((c) => c.windowId)).toEqual([second]);
      expect(window.historyLength).toBe(1);
      window.replace(`${B}/child`);
      await settle(30_000);
      const third = of(window).windowId;
      expect(third).not.toBe(second);
      await boundTo(root, window);
    }
  );

  for (const type of ['back_forward', 'reload', 'navigate'] as const) {
    row(
      `a tab restored after the browser restarts (navigation type ${type}): a new id, no parent link`,
      async () => {
        const root = world.tab(`${A}/root`);
        const { window } = await open(root, '/child');
        const id = of(window).windowId;
        root.closeFromOutside();
        window.closeFromOutside();
        await settle(60_000);
        const restored = world.restore(window, type);
        await settle(30_000);
        expect(of(restored).windowId).not.toBe(id);
        expect(restored.closed).toBe(false);
        expect(of(restored).path).toEqual([of(restored).windowId]);
      }
    );
  }

  row(
    'back and forward: from the back/forward cache, or loaded again, the id and the parent link are kept',
    async () => {
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      window.freeze();
      window.thaw();
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      window.navigate(`${A}/plain`);
      window.back(`${A}/child`);
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      await boundTo(root, window);
    }
  );

  row(
    'a prerendered page claims no id and writes nothing until it is shown',
    async () => {
      const tab = world.prerendered(`${A}/root`);
      await settle(5_000);
      expect(tab.sessionStorage.getItem('iwpc:tree:slot:top')).toBeNull();
      tab.activate();
      await settle(2_000);
      expect(slot(tab)).toBe(of(tab).windowId);
      // A prerendered navigation of a child: its id and its link are kept.
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child');
      const id = of(window).windowId;
      window.navigatePrerendered(`${A}/child`);
      await settle(1_000);
      expect(window.closed).toBe(false);
      window.activate();
      await settle(30_000);
      expect(of(window).windowId).toBe(id);
      expect(of(window).path).toEqual([of(root).windowId, id]);
      await boundTo(root, window);
    }
  );

  row(
    'a same-origin iframe: kept across reloads; a remounted, cloned or inserted frame is a new window and does not change the original',
    async () => {
      const root = world.tab(`${A}/root`);
      root.frame(`${A}/child`);
      const frame = last();
      const key = root.frameElements[0]!.getAttribute('data-iwpc-frame')!;
      const id = of(frame).windowId;
      root.cloneFrame(0, `${A}/child`);
      const clone = last();
      await settle(2_000);
      const cloneKey = root.frameElements[1]!.getAttribute('data-iwpc-frame');
      expect(of(clone).windowId).not.toBe(id);
      expect(cloneKey).not.toBe(key);
      expect(slot(root, `frame:${key}`)).toBe(id);
      expect(slot(root, `frame:${cloneKey!}`)).toBe(of(clone).windowId);
      root.frameBefore(0, `${A}/child`);
      await settle(2_000);
      frame.reload();
      await settle(2_000);
      expect(of(frame).windowId).toBe(id);
      clone.reload();
      await settle(2_000);
      expect(of(clone).windowId).not.toBe(id);
    }
  );

  row(
    'a cross-origin iframe: kept across a reload; after a frame is inserted before it, a new id (stated limit)',
    async () => {
      const root = world.tab(`${A}/root`);
      root.frame(`${B}/child`);
      const frame = last();
      const id = of(frame).windowId;
      frame.reload();
      await settle(2_000);
      expect(of(frame).windowId).toBe(id);
      root.frameBefore(0, `${B}/child`);
      const inserted = last();
      await settle(2_000);
      expect(of(inserted).windowId).not.toBe(id);
      frame.reload();
      await settle(2_000);
      expect(of(frame).windowId).not.toBe(id);
      expect(of(frame).windowId).not.toBe(of(inserted).windowId);
    }
  );

  it('state no slot names, and frame slots not alive for an hour, are removed', async () => {
    const root = world.tab(`${A}/root`);
    root.frame(`${A}/child`);
    const key = root.frameElements[0]!.getAttribute('data-iwpc-frame')!;
    root.sessionStorage.setItem(
      'iwpc:tree:window:ghost:parent',
      JSON.stringify({})
    );
    root.frameElements[0]!.remove();
    await settle(3_600_000 + 10_000);
    root.reload();
    await settle();
    expect(
      root.sessionStorage.getItem(`iwpc:tree:slot:frame:${key}`)
    ).toBeNull();
    expect(
      root.sessionStorage.getItem('iwpc:tree:window:ghost:parent')
    ).toBeNull();
    expect(slot(root)).toBe(of(root).windowId);
  });
});

describe('a release is a release (#92 round 2, findings 2 and 3)', () => {
  const HB = { interval: 1_000, timeout: 3_000 };
  beforeEach(() => {
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
  });

  it('peer.close() while the session is down: the child learns it when the session is back and stays open as a root', async () => {
    const net = { stalled: false };
    world.tap((data) => (net.stalled ? [] : [data]));
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/hb', { heartbeat: HB });
    net.stalled = true;
    await settle(4_000);
    expect(peer.state).toBe('reconnecting');
    peer.close();
    expect(of(root).children).toEqual([]);
    expect(peer.windowId).toBeUndefined();
    net.stalled = false;
    await settle(3_000);
    expect(peer.state).toBe('closed');
    expect(of(window).path).toEqual([of(window).windowId]);
    root.closeFromOutside();
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('peer.close() while the child is between pages: its next page is told and stays open as a root', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child');
    window.unload();
    await settle();
    peer.close();
    window.navigation = 'reload';
    window.load();
    await settle(1_000);
    expect(peer.state).toBe('closed');
    expect(of(window).path).toEqual([of(window).windowId]);
    await settle(30_000);
    expect(window.closed).toBe(false);
    root.closeFromOutside();
    await settle(30_000);
    expect(window.closed).toBe(false);
  });

  it('peer.close() while the child is between pages closes the peer at once (round 3, finding 4)', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child', {
      adoptTimeout: 5_000
    });
    const states: string[] = [];
    peer.onStateChange((state) => states.push(state));
    window.unload();
    await settle();
    const call = peer.call.hang();
    call.catch(() => {});
    peer.close();
    expect(peer.state).toBe('closed');
    expect(states.at(-1)).toBe('closed');
    await expect(call).rejects.toBeDefined();
    await expect(peer.call.ping()).rejects.toBeDefined();
    peer.close();
    expect(peer.state).toBe('closed');
  });

  it('a released child whose next page comes after the release is forgotten is a new root, not closed', async () => {
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/child', {
      adoptTimeout: 5_000
    });
    const id = of(window).windowId;
    window.unload();
    await settle();
    peer.close();
    // Past twice the adopt timeout and the margin: nothing is kept, and
    // the next page does not take the window over either.
    await settle(16_000);
    window.load();
    await settle(30_000);
    expect(window.closed).toBe(false);
    expect(of(window).windowId).not.toBe(id);
    expect(of(window).path).toEqual([of(window).windowId]);
  });

  it('attaching a window again while its release is kept: the new edge takes it', async () => {
    const root = world.tab(`${A}/root`);
    const ref = root.frame(`${A}/child`);
    const frame = last();
    const first = await until(
      of(root).attach(asWindow(ref as never), { remote: api })
    );
    frame.unload();
    await settle();
    first.close();
    const again = of(root).attach(asWindow(ref as never), { remote: api });
    frame.load();
    const peer = await until(again);
    expect(peer.state).toBe('connected');
    expect(of(root).children.map((c) => c.windowId)).toEqual([
      of(frame).windowId
    ]);
    expect(of(frame).path).toEqual([of(root).windowId, of(frame).windowId]);
  });

  it('peer.close() and dispose() asked for from inside a step: the releases go first, no child closes', async () => {
    const root = world.tab(`${A}/root`);
    const one = await open(root, '/child');
    const two = await open(root, '/child');
    const three = await open(root, '/child');
    one.peer.onStateChange((state) => {
      if (state !== 'closed') return;
      two.peer.close();
      of(root).dispose();
    });
    one.peer.close();
    await settle(30_000);
    for (const w of [one.window, two.window, three.window]) {
      expect(w.closed).toBe(false);
      expect(of(w).path).toEqual([of(w).windowId]);
    }
  });

  it('a detached child that gives up on its parent: its own closeWindow() resolves unreachable', async () => {
    answers['/hb'] = () => new Promise<boolean>(() => {});
    const net = { stalled: false };
    world.tap((data) => (net.stalled ? [] : [data]));
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/hb', {
      heartbeat: HB,
      lifetime: 'detached',
      adoptTimeout: 5_000
    });
    net.stalled = true;
    await settle(4_000);
    const own = of(window).closeWindow();
    expect(await until(own)).toEqual({ closed: false, reason: 'unreachable' });
    expect(window.closed).toBe(false);
  });
});

describe('nothing for an old page reaches the next one (#92 round 2, finding 7)', () => {
  const HB = { interval: 1_000, timeout: 3_000 };
  beforeEach(() => {
    registerPage(`${A}/hb`, { parent: true, heartbeat: HB });
  });

  it('a hung edge whose session comes back to the child’s next page: no request goes out before its hello', async () => {
    answers['/hb'] = () => new Promise<boolean>(() => {});
    const net = { stalled: false, holdHello: false };
    const ops: string[] = [];
    world.tap((data) => {
      if (net.stalled) return [];
      const op = treeOp(data);
      if (net.holdHello && op === 'hello') return [];
      if (op !== undefined) ops.push(op);
      return [data];
    });
    const root = world.tab(`${A}/root`);
    const { peer, window } = await open(root, '/hb', { heartbeat: HB });
    net.stalled = true;
    await settle(4_000);
    // The child's page ends while nothing gets through: the parent does
    // not hear of it.
    window.reload();
    net.stalled = false;
    net.holdHello = true;
    ops.length = 0;
    await settle(500);
    expect(ops).toContain('link');
    const asked = peer.closeWindow();
    asked.catch(() => {});
    await settle(500);
    expect(ops).not.toContain('ask');
  });
});

describe('no unhandled rejections (#92 round 2, finding 8)', () => {
  it('a parent disposed while answering its child’s closeWindow()', async () => {
    answers['/child'] = () => new Promise<boolean>(() => {});
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child');
    const own = of(window).closeWindow();
    own.catch(() => {});
    await settle();
    of(root).dispose();
    await settle(1_000);
  });

  it('a window disposed while answering its parent’s tree query', async () => {
    const { root, middle } = await threeLevels();
    world.tap((data) => (treeOp(data) === 'reply' ? [] : [data]));
    const tree = of(root).tree({ timeout: 1_000 });
    await settle(100);
    of(middle.window).dispose();
    const node = await until(tree);
    expect(node.children).toHaveLength(1);
  });
});

describe('a noopener child that comes back over a page without iwpc', () => {
  for (const locks of [false, true]) {
    it(`finds its parent again: the parent lists it, its path names the parent (${locks ? 'with' : 'without'} Web Locks)`, async () => {
      world.dispose();
      newWorld(locks);
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child', { noopener: true });
      const id = of(window).windowId;
      await settle(1_000);
      expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
      // The next page's URL has no connection id: the tab kept it.
      window.navigate(`${A}/plain`);
      await settle(1_000);
      window.navigate(`${A}/child`);
      await settle(30_000);
      expect(window.closed).toBe(false);
      expect(of(window).windowId).toBe(id);
      expect(of(window).path).toEqual([of(root).windowId, id]);
      expect(of(root).children.map((c) => c.windowId)).toEqual([id]);
      root.closeFromOutside();
      await settle(2_000);
      expect(window.closed).toBe(true);
    });

    it(`away longer than anything waits: the old link drops on both sides; the next page links anew only where the parent still listens (${locks ? 'with' : 'without'} Web Locks)`, async () => {
      world.dispose();
      newWorld(locks);
      const root = world.tab(`${A}/root`);
      const { window } = await open(root, '/child', {
        noopener: true,
        lifetime: 'detached'
      });
      const id = of(window).windowId;
      await settle(1_000);
      window.navigate(`${A}/plain`);
      await settle(60_000);
      expect(of(root).children).toEqual([]);
      window.navigate(`${A}/child`);
      await settle(30_000);
      const now = of(window).windowId;
      expect(now).not.toBe(id);
      expect(window.closed).toBe(false);
      if (locks) {
        // The parent let the connection go (the child's lock stayed free):
        // the next page finds no one on it and stays a root.
        expect(of(window).path).toEqual([now]);
        expect(of(root).children).toEqual([]);
      } else {
        // The parent still listens on the connection: a new child.
        expect(of(window).path).toEqual([of(root).windowId, now]);
        expect(of(root).children.map((c) => c.windowId)).toEqual([now]);
      }
    });
  }

  it('a bound child that lost its parent names no parent once its page ended', async () => {
    world.dispose();
    newWorld(true);
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', {
      noopener: true,
      handshakeTimeout: 2_000
    });
    const id = of(window).windowId;
    await settle(1_000);
    // Away longer than the parent waits on the connection, shorter than
    // the child's adopt timeout: its next page is the same window, and
    // nobody answers on its connection any more.
    window.navigate(`${A}/plain`);
    await settle(5_000);
    window.navigate(`${A}/child`);
    await settle(30_000);
    expect(of(window).windowId).toBe(id);
    expect(window.closed).toBe(true);
    expect(of(window).path).toEqual([id]);
    expect(of(root).children).toEqual([]);
  });

  it('a disposed child names no parent, and its parent lists it no more', async () => {
    const root = world.tab(`${A}/root`);
    const { window } = await open(root, '/child', { noopener: true });
    const id = of(window).windowId;
    await settle(1_000);
    of(window).dispose();
    await settle(2_000);
    expect(of(window).path).toEqual([id]);
    expect(of(root).children).toEqual([]);
  });
});
