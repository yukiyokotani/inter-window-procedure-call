import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { World, asWindow } from '../test-helpers/world';
import type { FakeLockManager } from '../test-helpers/world';
import { PAGE_LOCK_PREFIX, PageLock, WindowLock } from './lock';

/**
 * The page lock and the window lock on fake lock managers. The tree's use
 * of them: `shell.test.ts`; real browsers: `browser/tree.spec.ts`.
 */

const A = 'https://a.test';
let world: World;

beforeEach(() => {
  vi.useFakeTimers();
  world = new World({ locks: true });
});

afterEach(() => {
  world.dispose();
  vi.useRealTimers();
});

async function settle(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0);
}

const manager = (): FakeLockManager => world.locksFor(A)!;

describe('PageLock', () => {
  it('names the lock only once it is held, and says so (#94 review, A4)', async () => {
    const page = world.tab(`${A}/plain`);
    const lock = new PageLock(asWindow(page));
    const heard: string[] = [];
    lock.onHeld((name) => heard.push(name));
    expect(lock.name).toBeUndefined();
    await settle();
    expect(lock.name?.startsWith(PAGE_LOCK_PREFIX)).toBe(true);
    expect(heard).toEqual([lock.name]);
  });

  it('a lock taken away is not named any more; a new one is taken and announced (A5)', async () => {
    const page = world.tab(`${A}/plain`);
    const lock = new PageLock(asWindow(page));
    const heard: string[] = [];
    lock.onHeld((name) => heard.push(name));
    await settle();
    const first = lock.name!;
    manager().steal(first);
    await settle();
    expect(lock.name).not.toBe(first);
    expect(lock.name?.startsWith(PAGE_LOCK_PREFIX)).toBe(true);
    expect(heard).toEqual([first, lock.name]);
  });
});

describe('WindowLock (#94 review, A3)', () => {
  it('free: this page holds it', async () => {
    const page = world.tab(`${A}/plain`);
    const answers: boolean[] = [];
    new WindowLock(asWindow(page)).hold('w', 1_000, (ours) =>
      answers.push(ours)
    );
    await settle();
    expect(answers).toEqual([true]);
  });

  it('held by a live page for longer than the grace: a copy', async () => {
    const owner = world.tab(`${A}/plain`);
    new WindowLock(asWindow(owner)).hold('w', 1_000, () => {});
    await settle();
    const copy = world.tab(`${A}/plain`);
    const answers: boolean[] = [];
    new WindowLock(asWindow(copy)).hold('w', 1_000, (ours) =>
      answers.push(ours)
    );
    await settle(999);
    expect(answers).toEqual([]);
    await settle(1);
    expect(answers).toEqual([false]);
  });

  it('released within the grace (the previous page’s release lands late): this page holds it', async () => {
    const previous = world.tab(`${A}/plain`);
    const old = new WindowLock(asWindow(previous));
    old.hold('w', 1_000, () => {});
    await settle();
    const next = world.tab(`${A}/plain`);
    const answers: boolean[] = [];
    new WindowLock(asWindow(next)).hold('w', 1_000, (ours) =>
      answers.push(ours)
    );
    await settle(300);
    old.release();
    await settle();
    expect(answers).toEqual([true]);
    // Answered once: the grace running out changes nothing.
    await settle(2_000);
    expect(answers).toEqual([true]);
  });

  it('a page that gave up on the lock does not take it later', async () => {
    const owner = world.tab(`${A}/plain`);
    const first = new WindowLock(asWindow(owner));
    first.hold('w', 1_000, () => {});
    await settle();
    const copy = world.tab(`${A}/plain`);
    new WindowLock(asWindow(copy)).hold('w', 1_000, () => {});
    await settle(1_000);
    first.release();
    await settle();
    const later = world.tab(`${A}/plain`);
    const answers: boolean[] = [];
    new WindowLock(asWindow(later)).hold('w', 1_000, (ours) =>
      answers.push(ours)
    );
    await settle();
    expect(answers).toEqual([true]);
  });

  it('without Web Locks every page is taken at its word', () => {
    const plain = new World();
    const page = plain.tab(`${A}/plain`);
    const answers: boolean[] = [];
    new WindowLock(asWindow(page)).hold('w', 1_000, (ours) =>
      answers.push(ours)
    );
    expect(answers).toEqual([true]);
    plain.dispose();
  });
});
