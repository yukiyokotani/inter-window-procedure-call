import type { Page } from '@playwright/test';

import {
  call,
  childCallsParent,
  childLab,
  expect,
  labParent,
  openChild,
  test
} from './lab';

/**
 * Isolation: independent apps on one origin, with the same and with
 * different channel names, several parents each with their own children,
 * and buses. No handler may run for the wrong peer.
 */

const hellos = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { lab: { hellos: string[] } }).lab.hellos
  );

const whoami = async (page: Page, id: string) => {
  const r = await call(page, id, 'whoami');
  if (!r.ok) throw new Error(`${id}: ${r.error}`);
  return r.value as { name: string; loadId: string; runs: number };
};

for (const sameChannel of [true, false]) {
  test(`two noopener apps on one origin, ${sameChannel ? 'same' : 'different'} channel name: no cross-talk`, async ({
    page,
    context
  }) => {
    const second = await context.newPage();
    await labParent(page, { name: 'appA' });
    await labParent(second, { name: 'appB' });
    const channelA = sameChannel ? 'shared' : 'chan-a';
    const channelB = sameChannel ? 'shared' : 'chan-b';
    const kidsA = [
      await openChild(page, 'a1', { noopener: true, channel: channelA }),
      await openChild(page, 'a2', { noopener: true, channel: channelA })
    ];
    const kidsB = [
      await openChild(second, 'b1', { noopener: true, channel: channelB }),
      await openChild(second, 'b2', { noopener: true, channel: channelB })
    ];

    // Each parent reaches exactly its own children.
    expect((await whoami(page, 'a1')).name).toBe('a1');
    expect((await whoami(page, 'a2')).name).toBe('a2');
    expect((await whoami(second, 'b1')).name).toBe('b1');
    expect((await whoami(second, 'b2')).name).toBe('b2');

    // Each child reaches exactly its own parent.
    for (const kid of [...kidsA, ...kidsB]) {
      const own = await childLab(kid, (lab) => lab.name);
      const r = await childCallsParent(kid, 'hello', { from: own });
      expect(r).toMatchObject({ ok: true });
    }
    expect((await hellos(page)).sort()).toEqual(['a1', 'a2']);
    expect((await hellos(second)).sort()).toEqual(['b1', 'b2']);

    // Handlers ran only for their own peer: 1 whoami each, nothing on strangers.
    for (const kid of [...kidsA, ...kidsB]) {
      expect(await childLab(kid, (lab) => lab.runs)).toBe(1);
    }
  });
}

test('several parents, each with its own children (window mode), calls stay inside each family', async ({
  context
}) => {
  const parents: Page[] = [];
  const kids: Page[][] = [];
  for (const name of ['p0', 'p1', 'p2']) {
    const parent = await context.newPage();
    await labParent(parent, { name });
    parents.push(parent);
    kids.push([]);
  }
  for (const [i, parent] of parents.entries()) {
    for (const j of [0, 1, 2]) {
      kids[i]!.push(await openChild(parent, `k${i}${j}`, { noopener: false }));
    }
  }
  const results = await Promise.all(
    parents.flatMap((parent, i) =>
      [0, 1, 2].map((j) => whoami(parent, `k${i}${j}`))
    )
  );
  expect(results.map((r) => r.name)).toEqual(
    [0, 1, 2].flatMap((i) => [0, 1, 2].map((j) => `k${i}${j}`))
  );
  for (const [i, family] of kids.entries()) {
    for (const [j, kid] of family.entries()) {
      const r = await childCallsParent(kid, 'hello', { from: `k${i}${j}` });
      expect(r).toMatchObject({ ok: true, value: `p${i}` });
    }
  }
  for (const [i, parent] of parents.entries()) {
    expect((await hellos(parent)).sort()).toEqual([
      `k${i}0`,
      `k${i}1`,
      `k${i}2`
    ]);
  }
});

test.describe('bus', () => {
  const emit = (page: Page, text: string) =>
    page.evaluate((t) => {
      const lab = (
        window as unknown as {
          lab: {
            name: string;
            bus: { emit: { said(p: { from: string; text: string }): void } };
          };
        }
      ).lab;
      lab.bus.emit.said({ from: lab.name, text: t });
    }, text);
  const heard = (page: Page) =>
    page.evaluate(() =>
      (
        window as unknown as { lab: { busLog: Array<{ text: string }> } }
      ).lab.busLog.map((m) => m.text)
    );

  test('same name reaches every other window of the origin, a different name reaches none; no echo to the sender', async ({
    context
  }) => {
    const [a, b, c, d] = (await Promise.all(
      [0, 1, 2, 3].map(() => context.newPage())
    )) as [Page, Page, Page, Page];
    await labParent(a, { name: 'a', bus: 'x' });
    await labParent(b, { name: 'b', bus: 'x' });
    await labParent(c, { name: 'c', bus: 'x' });
    await labParent(d, { name: 'd', bus: 'y' });

    await emit(a, 'from-a');
    await emit(d, 'from-d');
    await expect.poll(() => heard(b)).toEqual(['from-a']);
    await expect.poll(() => heard(c)).toEqual(['from-a']);
    await expect.poll(() => heard(a)).toEqual([]);
    await expect.poll(() => heard(d)).toEqual([]);
    // Give a misrouted message time to show up.
    await a.waitForTimeout(300);
    expect(await heard(d)).toEqual([]);
    expect(await heard(b)).toEqual(['from-a']);
  });

  test('a bus does not carry a connection’s traffic and vice versa', async ({
    page
  }) => {
    // A noopener connection and a bus with the *same* name as its channel.
    await labParent(page, { name: 'p', bus: 'iwpc' });
    const child = await openChild(page, 'c', {
      noopener: true,
      channel: 'iwpc'
    });
    await emit(page, 'x');
    await page.waitForTimeout(300);
    expect(await childLab(child, (lab) => lab.runs)).toBe(0);
    expect((await call(page, 'c', 'echo', { v: 7 })).ok).toBe(true);
    expect(await heard(page)).toEqual([]);
  });
});
