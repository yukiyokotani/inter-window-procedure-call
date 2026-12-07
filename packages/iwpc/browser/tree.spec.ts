import { expect, test as base } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

import type { TreePage } from './pages/tree';

/**
 * The window tree (#73) in real browsers: cascades, reload policies,
 * refusals, forced closes, silent deaths, `noopener`, frames, a second
 * origin and re-adoption. Pages: `browser/pages/tree.*`. The same
 * scenarios on fake windows: `src/tree/shell.test.ts`.
 */

const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ context }, use) => {
      const errors: string[] = [];
      const watch = (page: Page) => {
        page.on('pageerror', (e) => errors.push(`${page.url()}: ${e.message}`));
      };
      context.pages().forEach(watch);
      context.on('page', watch);
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true }
  ]
});

/** Runs `f` on a tree page's driver (sent as source: it may use only its argument). */
const on = <T>(
  page: Page,
  f: (t: TreePage, arg: string) => T | Promise<T>,
  arg?: string
): Promise<T> =>
  page.evaluate(
    `(${f.toString()})(window.t, ${JSON.stringify(arg ?? null)})`
  ) as Promise<T>;

const CHILD = '/tree.html?parent=1';

async function root(page: Page, path = '/tree.html'): Promise<void> {
  await page.goto(path);
  await expect(page.locator('body[data-ready]')).toBeAttached();
}

/** Opens `url` from `page`; the popup and its window id. */
async function open(
  context: BrowserContext,
  page: Page,
  url: string,
  options: Record<string, unknown> = {}
): Promise<{ page: Page; id: string }> {
  const [popup, id] = await Promise.all([
    // The context's `page` event: Firefox emits no `popup` for `noopener`.
    context.waitForEvent('page'),
    page.evaluate(
      `window.t.open(${JSON.stringify(url)}, ${JSON.stringify(options)})`
    ) as Promise<string>
  ]);
  await expect(popup.locator('body[data-ready]')).toBeAttached();
  return { page: popup, id };
}

async function threeLevels(
  context: BrowserContext,
  page: Page,
  options: Record<string, unknown> = {},
  leafUrl = CHILD
) {
  await root(page);
  const middle = await open(context, page, CHILD, options);
  const leaf = await open(context, middle.page, leafUrl);
  return { middle, leaf };
}

const closed = (page: Page) =>
  expect.poll(() => page.isClosed(), { timeout: 10_000 });

test('closing the root closes the bound tree', async ({ context, page }) => {
  const { middle, leaf } = await threeLevels(context, page);
  await page.close();
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
});

test('a root reload under policy close closes the tree', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(context, page);
  await page.reload();
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
});

test('a root reload under policy keep: the next page adopts the child', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(context, page, {
    onParentReload: 'keep',
    adoptTimeout: 8_000
  });
  await page.reload();
  await expect(page.locator('body[data-ready]')).toBeAttached();
  expect(await on(page, (t) => t.kept())).toEqual([middle.id]);
  expect(await on(page, (t, id) => t.adopt(id), middle.id)).toBe(middle.id);
  expect(await on(page, (t, id) => t.ping(id), middle.id)).toBe(middle.id);
  expect(middle.page.isClosed()).toBe(false);
  expect(leaf.page.isClosed()).toBe(false);
  const rootId = await on(page, (t) => t.windowId);
  await expect
    .poll(() => on(leaf.page, (t) => t.path()))
    .toEqual([rootId, middle.id, leaf.id]);
  // Still bound to the new page.
  await page.close();
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
});

test('a kept child that is not adopted closes after its adoptTimeout', async ({
  context,
  page
}) => {
  const { middle } = await threeLevels(context, page, {
    onParentReload: 'keep',
    adoptTimeout: 1_500
  });
  await page.reload();
  await closed(middle.page).toBe(true);
});

test('closing the middle window closes its bound child; the root stays', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(context, page);
  expect(await on(page, (t, id) => t.closeChild(id), middle.id)).toEqual({
    closed: true
  });
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
  expect(await on(page, (t) => t.children())).toEqual([]);
});

test('a middle window that dies silently: its child closes, the root drops it', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(context, page);
  await on(middle.page, (t) => t.silence());
  await middle.page.close();
  await closed(leaf.page).toBe(true);
  await expect.poll(() => on(page, (t) => t.children())).toEqual([]);
});

test('a refusal closes nothing and names the window that refused', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(
    context,
    page,
    {},
    `${CHILD}&refuse=1`
  );
  const leafPath = await on(leaf.page, (t) => t.path());
  expect(await on(page, (t, id) => t.closeChild(id), middle.id)).toEqual({
    closed: false,
    reason: 'refused',
    by: leafPath
  });
  expect(middle.page.isClosed()).toBe(false);
  expect(leaf.page.isClosed()).toBe(false);
  expect(await on(page, (t, id) => t.ping(id), middle.id)).toBe(middle.id);
});

test('a forced close asks nothing and closes the closing set', async ({
  context,
  page
}) => {
  const { middle, leaf } = await threeLevels(
    context,
    page,
    {},
    `${CHILD}&refuse=1`
  );
  expect(
    await on(page, (t, id) => t.closeChild(id, { force: true }), middle.id)
  ).toEqual({ closed: true });
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
});

// Which page carries it out is a race here: the old page, the new one, or
// this page through its window reference (T11). That the new page does when
// the old one never saw the request is checked on fake windows
// (`shell.test.ts`, "a forced close lost with the old page").
test('a forced close crossing the window’s reload closes it', async ({
  context,
  page
}) => {
  await root(page);
  const child = await open(context, page, `${CHILD}&refuse=1`);
  const result = on(
    page,
    (t, id) => t.closeChild(id, { force: true }),
    child.id
  );
  await child.page.reload().catch(() => {});
  expect(await result).toEqual({ closed: true });
  await closed(child.page).toBe(true);
});

test('noopener children join the tree and close with it', async ({
  context,
  page
}) => {
  await root(page);
  const middle = await open(context, page, CHILD, { noopener: true });
  const leaf = await open(context, middle.page, CHILD);
  const rootId = await on(page, (t) => t.windowId);
  expect(await on(leaf.page, (t) => t.path())).toEqual([
    rootId,
    middle.id,
    leaf.id
  ]);
  await page.close();
  await closed(middle.page).toBe(true);
  await closed(leaf.page).toBe(true);
});

// Layer 2: each page's Web Lock. A `noopener` edge has no window reference
// and no heartbeat here; without the lock, a silent end would go unnoticed
// (the child) or take the handshake timeout, 10 s (the parent).
test('a noopener child notices its parent died silently within 2 s, by its Web Lock', async ({
  context,
  page
}) => {
  await root(page);
  const child = await open(context, page, CHILD, { noopener: true });
  await on(page, (t) => t.silence());
  await page.close();
  await expect.poll(() => child.page.isClosed(), { timeout: 2_000 }).toBe(true);
});

test('a parent notices a noopener child died silently within 2 s, by its Web Lock', async ({
  context,
  page
}) => {
  await root(page);
  const child = await open(context, page, CHILD, { noopener: true });
  await on(child.page, (t) => t.silence());
  await child.page.close();
  await expect
    .poll(() => on(page, (t) => t.children()), { timeout: 2_000 })
    .toEqual([]);
});

test('a bound iframe is removed when it is closed', async ({ page }) => {
  await root(page);
  const id = await on(page, (t) => t.frame('/tree.html?parent=1', 'bound'));
  expect(await on(page, (t) => t.frames())).toBe(1);
  expect(await on(page, (t, id) => t.closeChild(id), id)).toEqual({
    closed: true
  });
  expect(await on(page, (t) => t.frames())).toBe(0);
});

test('a cross-origin child joins the tree and closes on request', async ({
  context,
  page
}, info) => {
  await root(page);
  const base = new URL(info.project.use.baseURL ?? 'http://127.0.0.1:4180');
  const other = `http://localhost:${base.port}/tree.html?parent=1&parentOrigin=${encodeURIComponent(base.origin)}`;
  const child = await open(context, page, other);
  expect(await on(child.page, (t) => t.parent)).toBe('connected');
  expect(await on(page, (t) => t.children())).toEqual([child.id]);
  expect(await on(page, (t, id) => t.closeChild(id), child.id)).toEqual({
    closed: true
  });
  await closed(child.page).toBe(true);
});

test('a detached child outlives its parent and becomes a root', async ({
  context,
  page
}) => {
  await root(page);
  const child = await open(context, page, CHILD, { lifetime: 'detached' });
  await page.close();
  await expect.poll(() => on(child.page, (t) => t.path())).toEqual([child.id]);
  expect(child.page.isClosed()).toBe(false);
});

test('tree() reports the subtree', async ({ context, page }) => {
  const { middle, leaf } = await threeLevels(context, page);
  const rootId = await on(page, (t) => t.windowId);
  expect(await on(page, (t) => t.tree())).toEqual({
    windowId: rootId,
    lifetime: 'root',
    state: 'connected',
    children: [
      {
        windowId: middle.id,
        lifetime: 'bound',
        state: 'connected',
        children: [
          {
            windowId: leaf.id,
            lifetime: 'bound',
            state: 'connected',
            children: []
          }
        ]
      }
    ]
  });
});

test.describe('release (T13)', () => {
  test('peer.close() releases a bound child: it stays open as a root, listed by neither side', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    expect(await on(page, (t, id) => t.lifetimeOf(id), child.id)).toBe('bound');
    await on(page, (t, id) => t.release(id), child.id);
    await expect
      .poll(() => on(child.page, (t) => t.path()))
      .toEqual([child.id]);
    expect(await on(page, (t) => t.children())).toEqual([]);
    expect(await on(page, (t, id) => t.lifetimeOf(id), child.id)).toBeNull();
    expect(await on(child.page, (t) => t.tree())).toMatchObject({
      windowId: child.id,
      lifetime: 'root'
    });
    // Its former parent's end no longer reaches it.
    await page.close();
    await child.page.waitForTimeout(1_000);
    expect(child.page.isClosed()).toBe(false);
  });

  test('a child that closes its parent peer detaches and becomes a root', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    await on(child.page, (t) => t.leaveParent());
    await expect.poll(() => on(page, (t) => t.children())).toEqual([]);
    expect(await on(child.page, (t) => t.path())).toEqual([child.id]);
    await page.close();
    await child.page.waitForTimeout(1_000);
    expect(child.page.isClosed()).toBe(false);
  });

  test('dispose() with the page alive releases: the child outlives the next page', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    await on(page, (t) => t.dispose());
    await expect
      .poll(() => on(child.page, (t) => t.path()))
      .toEqual([child.id]);
    await page.reload();
    await child.page.waitForTimeout(1_000);
    expect(child.page.isClosed()).toBe(false);
  });

  test('a release crossing a close request: the request resolves released, the child stays', async ({
    context,
    page
  }) => {
    await root(page);
    // The release goes out right behind the ask, before the child's
    // refusal can come back.
    const child = await open(context, page, CHILD);
    await on(child.page, (t) => {
      t.refuse = true;
    });
    const result = page.evaluate((id) => {
      const t = (window as unknown as { t: TreePage }).t;
      const pending = t.closeChild(id);
      t.release(id);
      return pending;
    }, child.id);
    expect(await result).toEqual({ closed: false, reason: 'released' });
    await expect
      .poll(() => on(child.page, (t) => t.path()))
      .toEqual([child.id]);
    expect(child.page.isClosed()).toBe(false);
  });
});

test('every window has its own id: popup, noopener popup, iframe and nested', async ({
  context,
  page
}) => {
  await root(page);
  const rootId = await on(page, (t) => t.windowId);
  const popup = await open(context, page, CHILD);
  const noopener = await open(context, page, CHILD, { noopener: true });
  const frame = await on(page, (t) => t.frame('/tree.html?parent=1'));
  // A frame in the popup, and a popup of the popup.
  const nestedFrame = await on(popup.page, (t) =>
    t.frame('/tree.html?parent=1')
  );
  const nestedPopup = await open(context, popup.page, CHILD);
  const ids = [
    rootId,
    popup.id,
    noopener.id,
    frame,
    nestedFrame,
    nestedPopup.id
  ];
  expect(new Set(ids).size).toBe(ids.length);
  for (const id of ids) expect(id).not.toBe('');
  // Each window says the same about itself.
  expect(await on(popup.page, (t) => t.windowId)).toBe(popup.id);
  expect(await on(nestedPopup.page, (t) => t.windowId)).toBe(nestedPopup.id);
  // A reload keeps the tab's id (the tree finds it again).
  await popup.page.reload();
  await expect(popup.page.locator('body[data-ready]')).toBeAttached();
  expect(await on(popup.page, (t) => t.windowId)).toBe(popup.id);
});

test.describe('window identity without the hand-over (#92 round 2)', () => {
  test('a child whose page ends without pagehide (a crash) and is reloaded keeps its id and stays bound', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD, { adoptTimeout: 3_000 });
    await on(child.page, (t) => t.silence());
    await child.page.reload();
    await expect(child.page.locator('body[data-ready]')).toBeAttached();
    expect(await on(child.page, (t) => t.windowId)).toBe(child.id);
    await child.page.waitForTimeout(4_000);
    expect(child.page.isClosed()).toBe(false);
    await expect.poll(() => on(page, (t) => t.children())).toEqual([child.id]);
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('React StrictMode on a reloaded child: the second instance is the same window, still bound', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, `${CHILD}&strict=1`, {
      adoptTimeout: 3_000
    });
    await child.page.reload();
    await expect(child.page.locator('body[data-ready]')).toBeAttached();
    expect(await on(child.page, (t) => t.windowId)).toBe(child.id);
    await child.page.waitForTimeout(4_000);
    expect(child.page.isClosed()).toBe(false);
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('a hand-over left by a page without iwpc: a popup’s copy is a new window, the tab’s next page the same one', async ({
    context,
    page
  }) => {
    await root(page);
    const id = await on(page, (t) => t.windowId);
    await page.goto('/plain.html');
    const [popup] = await Promise.all([
      context.waitForEvent('page'),
      page.evaluate(() => {
        window.open('/tree.html');
      })
    ]);
    await expect(popup.locator('body[data-ready]')).toBeAttached();
    expect(await on(popup, (t) => t.windowId)).not.toBe(id);
    await root(page);
    expect(await on(page, (t) => t.windowId)).toBe(id);
  });

  test('an iframe keeps its id across reloads; a new iframe in its place, or one inserted before it, does not take it', async ({
    page
  }) => {
    await root(page);
    const first = await on(page, (t) => t.frame('/tree.html?parent=1'));
    await on(page, (t) => t.reloadFrame(0));
    await expect.poll(() => on(page, (t) => t.frameIds())).toEqual([first]);
    await on(page, (t) => t.removeFrame(0));
    const second = await on(page, (t) => t.frame('/tree.html?parent=1'));
    expect(second).not.toBe(first);
    const inserted = await page.evaluate(() =>
      (window as unknown as { t: TreePage }).t.frameBefore(
        0,
        '/tree.html?parent=1'
      )
    );
    expect([first, second]).not.toContain(inserted);
    await on(page, (t) => t.reloadFrame(1));
    await on(page, (t) => t.reloadFrame(0));
    await expect
      .poll(() => on(page, (t) => t.frameIds()))
      .toEqual([inserted, second]);
    // Both are still this window's children.
    await expect
      .poll(async () => (await on(page, (t) => t.children())).sort())
      .toEqual([inserted, second].sort());
  });
});

/**
 * Rows of the decision table in `docs/DESIGN.md` ("Window identity") that
 * a driver can produce. Not here: a duplicated tab and a tab restored
 * after a browser restart (no driver API), prerendering (Chromium only,
 * by speculation rules), and a real renderer crash (Chromium's
 * `Page.crash` closes the target: it cannot be reloaded; the crash row is
 * emulated above with `silence()`): `src/tree/shell.test.ts` covers them
 * on fake windows.
 */
test.describe('window identity: the decision table (#92 round 3)', () => {
  const ready = (p: Page) =>
    expect(p.locator('body[data-ready]')).toBeAttached();

  test('reloads and back-navigations, repeated: the id is kept and the child stays bound (A3)', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    for (let i = 0; i < 4; i++) {
      await child.page.reload();
      await ready(child.page);
      expect(await on(child.page, (t) => t.windowId)).toBe(child.id);
      await child.page.goto('/plain.html');
      await child.page.goBack();
      await ready(child.page);
      await expect.poll(() => on(child.page, (t) => t.windowId)).toBe(child.id);
      await expect
        .poll(() => on(page, (t) => t.children()))
        .toEqual([child.id]);
    }
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('a noopener child that navigates over a page without iwpc to a URL without the connection id: it finds its parent again, and both sides agree', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD, { noopener: true });
    await expect.poll(() => on(page, (t) => t.children())).toEqual([child.id]);
    await child.page.goto('/plain.html');
    await child.page.goto(CHILD);
    await ready(child.page);
    expect(child.page.url()).not.toContain('__iwpc');
    const rootId = await on(page, (t) => t.windowId);
    await expect.poll(() => on(child.page, (t) => t.windowId)).toBe(child.id);
    await expect
      .poll(() => on(child.page, (t) => t.path()))
      .toEqual([rootId, child.id]);
    await expect.poll(() => on(page, (t) => t.children())).toEqual([child.id]);
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('location.replace() in a popup with one history entry: the id is kept and the child stays bound', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    expect(await child.page.evaluate(() => history.length)).toBe(1);
    await child.page.evaluate(() => {
      location.replace(location.href);
    });
    await child.page.waitForLoadState('load');
    await ready(child.page);
    await expect.poll(() => on(child.page, (t) => t.windowId)).toBe(child.id);
    await expect.poll(() => on(page, (t) => t.children())).toEqual([child.id]);
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('a popup whose iwpc is created only after a reload is a new window; its opener keeps its id and link', async ({
    context,
    page
  }) => {
    await root(page);
    const child = await open(context, page, CHILD);
    const [lazy] = await Promise.all([
      context.waitForEvent('page'),
      child.page.evaluate(() => {
        window.open('/tree-lazy.html');
      })
    ]);
    await expect(lazy.locator('body[data-plain]')).toBeAttached();
    await lazy.reload();
    await ready(lazy);
    await lazy.waitForTimeout(1_500);
    const lazyId = await on(lazy, (t) => t.windowId);
    expect(lazyId).not.toBe(child.id);
    expect(await on(child.page, (t) => t.windowId)).toBe(child.id);
    await expect.poll(() => on(page, (t) => t.children())).toEqual([child.id]);
    await page.close();
    await closed(child.page).toBe(true);
  });

  test('a cloned iframe element (its data-iwpc-frame copied) is a new window; the original keeps its id', async ({
    page
  }) => {
    await root(page);
    const first = await on(page, (t) => t.frame('/tree.html?parent=1'));
    await page.evaluate(() => {
      const original = document.querySelector('iframe');
      if (original === null) throw new Error('no frame');
      document.body.append(original.cloneNode(true));
    });
    await expect
      .poll(async () => (await on(page, (t) => t.frameIds()))[1] ?? null)
      .not.toBeNull();
    await page.waitForTimeout(1_500);
    const [, clone] = await on(page, (t) => t.frameIds());
    expect(clone).not.toBe(first);
    const keys = await page.evaluate(() =>
      [...document.querySelectorAll('iframe')].map((f) =>
        f.getAttribute('data-iwpc-frame')
      )
    );
    expect(keys[0]).not.toBe(keys[1]);
    await on(page, (t) => t.reloadFrame(0));
    await expect
      .poll(async () => (await on(page, (t) => t.frameIds()))[0])
      .toBe(first);
  });
});
