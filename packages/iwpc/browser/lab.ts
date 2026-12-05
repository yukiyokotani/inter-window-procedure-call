import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';

import type { ChildLab } from './pages/lab-child';
import type { CallResult, Lab, LabOpen } from './pages/lab-parent';

/** Helpers for the lab specs: scriptable parent and child pages. */

export type { CallResult, LabOpen };

export const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const watch = (page: Page) =>
        page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
      context.pages().forEach(watch);
      context.on('page', watch);
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true }
  ]
});

export { expect };

/**
 * Emulates a page whose timers are throttled to one wake-up per `period` ms
 * (what background tabs get: 1 s, and after five minutes hidden 60 s).
 * Playwright's browsers never hide a page, so the real thing cannot be
 * reached; this replaces `setTimeout` / `setInterval` before the page's own
 * code runs: every callback waits for the next multiple of `period`, and a
 * wake-up runs all due callbacks back to back, in order of their original
 * due time, with no event-loop turn between them (as a throttled queue
 * does). Messages are not delayed.
 */
export async function throttleTimers(page: Page, period: number) {
  await page.addInitScript((p: number) => {
    type Entry = { id: number; due: number; fn: () => void; every?: number };
    let next = 1;
    const entries = new Map<number, Entry>();
    let wake: number | undefined;
    const real = {
      setTimeout: window.setTimeout.bind(window),
      clearTimeout: window.clearTimeout.bind(window)
    };
    const arm = () => {
      if (wake !== undefined || entries.size === 0) return;
      const at = Math.ceil((Date.now() + 1) / p) * p;
      wake = real.setTimeout(() => {
        wake = undefined;
        const now = Date.now();
        const due = [...entries.values()]
          .filter((e) => e.due <= now)
          .sort((a, b) => a.due - b.due || a.id - b.id);
        for (const e of due) {
          if (!entries.has(e.id)) continue;
          if (e.every === undefined) entries.delete(e.id);
          else e.due = now + e.every;
          e.fn();
        }
        arm();
      }, at - Date.now());
    };
    const add = (fn: unknown, ms = 0, every?: number): number => {
      const id = next++;
      const entry: Entry = {
        id,
        due: Date.now() + Math.max(0, Number(ms) || 0),
        fn: () => (fn as () => void)(),
        ...(every === undefined ? {} : { every: Math.max(0, Number(ms) || 0) })
      };
      entries.set(id, entry);
      arm();
      return id;
    };
    (window as unknown as Record<string, unknown>)['setTimeout'] = (
      fn: unknown,
      ms?: number
    ) => add(fn, ms);
    (window as unknown as Record<string, unknown>)['setInterval'] = (
      fn: unknown,
      ms?: number
    ) => add(fn, ms, 1);
    const clear = (id?: number) => void entries.delete(id as number);
    (window as unknown as Record<string, unknown>)['clearTimeout'] = clear;
    (window as unknown as Record<string, unknown>)['clearInterval'] = clear;
  }, period);
}

export async function labParent(
  page: Page,
  query: Record<string, string> = {}
): Promise<void> {
  await page.goto(`/lab-parent.html?${new URLSearchParams(query)}`);
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

/** Opens child `id` and returns its page once both sides are connected. */
export async function openChild(
  parent: Page,
  id: string,
  options: LabOpen = {}
): Promise<Page> {
  const [popup, state] = await Promise.all([
    parent.context().waitForEvent('page'),
    parent.evaluate(
      ([i, o]) => (window as unknown as { lab: Lab }).lab.open(i, o),
      [id, options] as const
    )
  ]);
  expect(state).toBe('connected');
  await expect(popup.locator('body[data-state="connected"]')).toBeAttached();
  return popup;
}

/** Calls child `id` from the parent page; never throws on a failed call. */
export function call(
  parent: Page,
  id: string,
  method: 'echo' | 'sleep' | 'whoami' | 'hang' | 'bad',
  params?: unknown,
  options?: { timeout?: number }
): Promise<CallResult> {
  return parent.evaluate(
    ([i, m, p, o]) =>
      (window as unknown as { lab: Lab }).lab.call(
        i,
        m as 'echo',
        p,
        o as { timeout?: number }
      ),
    [id, method, params, options] as const
  );
}

export const peerStates = (parent: Page, id: string) =>
  parent.evaluate(
    (i) => (window as unknown as { lab: Lab }).lab.states.get(i) ?? [],
    id
  );

export const childLab = <T>(child: Page, fn: (lab: ChildLab) => T) =>
  child.evaluate(`(${fn.toString()})(window.lab)`) as Promise<Awaited<T>>;

/** Records a measurement on the test and prints it (grep `MEASURE`). */
export function measure(
  info: { project: { name: string }; annotations: unknown[] },
  what: string,
  value: unknown
): void {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  info.annotations.push({ type: 'measure', description: `${what}: ${text}` });
  console.log(`MEASURE [${info.project.name}] ${what}: ${text}`);
}

/** The child calls its parent (`hello`/`slow`); never throws. */
export const childCallsParent = (
  child: Page,
  method: 'hello' | 'slow',
  params: unknown,
  timeout?: number
) =>
  child.evaluate(
    async ([m, p, t]) => {
      const lab = (window as unknown as { lab: ChildLab }).lab;
      const start = performance.now();
      try {
        const peer = (await lab.peer) as unknown as {
          call: Record<string, (p: unknown, o?: unknown) => Promise<unknown>>;
        };
        const value = await peer.call[m as string]!(
          p,
          t === undefined ? undefined : { timeout: t }
        );
        return {
          ok: true as const,
          value,
          ms: Math.round(performance.now() - start)
        };
      } catch (e) {
        return {
          ok: false as const,
          error: e instanceof Error ? e.name : String(e),
          ms: Math.round(performance.now() - start)
        };
      }
    },
    [method, params, timeout] as const
  );
