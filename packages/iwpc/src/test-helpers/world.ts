import { vi } from 'vitest';

/**
 * Fake browser windows for the window tree's shell tests (`src/tree`):
 * tabs, popups and frames that post messages to each other, reload,
 * close, and keep `sessionStorage` across their pages. Every delivery is a
 * `setTimeout(0)`, so fake timers drive it. `MessageChannel` and
 * `BroadcastChannel` are replaced by in-memory ones while the world lives.
 * Real browsers: `browser/tree.spec.ts`.
 */

type Listener = (event: never) => void;

class Target {
  readonly #listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, listener: Listener): void {
    let set = this.#listeners.get(type);
    if (set === undefined) this.#listeners.set(type, (set = new Set()));
    set.add(listener);
  }
  removeEventListener(type: string, listener: Listener): void {
    this.#listeners.get(type)?.delete(listener);
  }
  dispatch(type: string, event: unknown): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) {
      (listener as (event: unknown) => void)(event);
    }
  }
  clear(): void {
    this.#listeners.clear();
  }
}

/**
 * Sees every message posted on a session port (`MessageChannel`) or a
 * `BroadcastChannel` (a `noopener` session): returns
 * the messages to deliver in its place (none drops it, two duplicate it).
 * For tests of what is sent, and of a hostile or broken other side.
 */
export type PortTap = (data: unknown) => readonly unknown[];
let portTap: PortTap | undefined;
/** How long a session message (port or channel) takes to arrive (ms). */
let portLatency = 0;

/**
 * The page whose code runs now (its script, or a message delivered to
 * it): a port it creates or receives is that page's. A port of a page
 * that is gone (a crash, a reload) neither sends nor receives, as in a
 * browser; outside any page (a timer) a port has no owner and lives on.
 * A window that closes itself still delivers what it posted before.
 */
interface PageRef {
  readonly window: FakeWindow;
  readonly page: number;
}
let running: PageRef | undefined;

function inPage<T>(page: PageRef | undefined, run: () => T): T {
  const prev = running;
  running = page ?? prev;
  try {
    return run();
  } finally {
    running = prev;
  }
}

function gone(page: PageRef | undefined): boolean {
  return (
    page !== undefined &&
    (page.window.pages !== page.page || page.window.crashed)
  );
}

class FakePort extends Target {
  other: FakePort | undefined;
  owner: PageRef | undefined = running;
  #started = false;
  #closed = false;
  readonly #queue: unknown[] = [];
  start(): void {
    this.#started = true;
    for (const data of this.#queue.splice(0))
      inPage(this.owner, () => this.dispatch('message', { data }));
  }
  postMessage(data: unknown): void {
    const other = this.other;
    if (this.#closed || other === undefined || gone(this.owner)) return;
    for (const message of portTap === undefined ? [data] : portTap(data)) {
      const copy = structuredClone(message);
      setTimeout(() => other.receive(copy), portLatency);
    }
  }
  receive(data: unknown): void {
    if (this.#closed || gone(this.owner)) return;
    if (this.#started)
      inPage(this.owner, () => this.dispatch('message', { data }));
    else this.#queue.push(data);
  }
  close(): void {
    this.#closed = true;
  }
}

class FakeMessageChannel {
  readonly port1 = new FakePort();
  readonly port2 = new FakePort();
  constructor() {
    this.port1.other = this.port2;
    this.port2.other = this.port1;
  }
}

const channels = new Map<string, Set<FakeBroadcastChannel>>();

class FakeBroadcastChannel extends Target {
  readonly #name: string;
  #closed = false;
  readonly owner: PageRef | undefined = running;
  constructor(name: string) {
    super();
    this.#name = name;
    let set = channels.get(name);
    if (set === undefined) channels.set(name, (set = new Set()));
    set.add(this);
  }
  postMessage(data: unknown): void {
    if (this.#closed || gone(this.owner)) return;
    const messages = portTap === undefined ? [data] : portTap(data);
    for (const other of channels.get(this.#name) ?? []) {
      if (other === this) continue;
      for (const message of messages) {
        const copy = structuredClone(message);
        setTimeout(() => {
          if (other.#closed || gone(other.owner)) return;
          inPage(other.owner, () => other.dispatch('message', { data: copy }));
        }, portLatency);
      }
    }
  }
  close(): void {
    this.#closed = true;
    channels.get(this.#name)?.delete(this);
  }
}

class FakeStorage {
  readonly #items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#items.set(key, value);
  }
  removeItem(key: string): void {
    this.#items.delete(key);
  }
  get length(): number {
    return this.#items.size;
  }
  key(index: number): string | null {
    return [...this.#items.keys()][index] ?? null;
  }
  copy(): FakeStorage {
    const next = new FakeStorage();
    for (const [k, v] of this.#items) next.setItem(k, v);
    return next;
  }
}

/**
 * A tab's session storage, one area per origin, as browsers keep it: the
 * frames of a tab share it (a same-origin `iframe` reads its embedder's
 * area), a popup opened without `noopener` starts with a copy of its
 * opener's, a duplicated tab with a copy of the original's.
 */
class TabStorage {
  readonly #areas = new Map<string, FakeStorage>();
  area(origin: string): FakeStorage {
    let area = this.#areas.get(origin);
    if (area === undefined) {
      area = new FakeStorage();
      this.#areas.set(origin, area);
    }
    return area;
  }
  copy(): TabStorage {
    const next = new TabStorage();
    for (const [origin, area] of this.#areas)
      next.#areas.set(origin, area.copy());
    return next;
  }
}

/** What a page's script does when it loads in a window. */
export type PageScript = (window: FakeWindow) => void;

interface LockEntry {
  readonly name: string;
  readonly owner: FakeWindow;
  readonly page: number;
  readonly grant: (lock: unknown) => unknown;
  readonly signal?: AbortSignal | undefined;
  readonly settle: (value: unknown) => void;
  readonly fail: (error: unknown) => void;
}

/**
 * One origin's (and storage partition's) `navigator.locks`, exclusive
 * locks only. A page's locks are released when it ends (unload, close,
 * crash), as browsers do; its pending requests are dropped.
 */
export class FakeLockManager {
  readonly #held = new Map<string, LockEntry>();
  readonly #waiting: LockEntry[] = [];
  /** How long a grant takes after the lock is free (ms). */
  grantDelay = 0;

  view(owner: FakeWindow): object {
    return {
      request: (
        name: string,
        options: { signal?: AbortSignal; ifAvailable?: boolean },
        grant: (lock: unknown) => unknown
      ) =>
        new Promise((settle, fail) => {
          const entry: LockEntry = {
            name,
            owner,
            page: owner.pages,
            grant,
            signal: options.signal,
            settle,
            fail
          };
          if (options.signal?.aborted === true) {
            fail(new DOMException('aborted', 'AbortError'));
            return;
          }
          if (this.#held.has(name)) {
            if (options.ifAvailable === true) {
              this.#run(entry, null);
              return;
            }
            this.#waiting.push(entry);
            options.signal?.addEventListener('abort', () => {
              const i = this.#waiting.indexOf(entry);
              if (i < 0) return;
              this.#waiting.splice(i, 1);
              fail(new DOMException('aborted', 'AbortError'));
            });
            return;
          }
          this.#grant(entry);
        }),
      query: () =>
        Promise.resolve({
          held: [...this.#held.values()].map((e) => ({ name: e.name })),
          pending: this.#waiting.map((e) => ({ name: e.name }))
        })
    };
  }

  /**
   * Another context takes the lock `name` (`steal: true`): its holder's
   * request rejects with an `AbortError`, and the lock stays held by the
   * thief until `free`d.
   */
  steal(name: string): void {
    const entry = this.#held.get(name);
    if (entry === undefined) return;
    entry.fail(new DOMException('stolen', 'AbortError'));
  }

  /** The page `owner` shows now ended: its locks go, its requests are dropped. */
  endPage(owner: FakeWindow): void {
    for (let i = this.#waiting.length - 1; i >= 0; i--) {
      if (this.#waiting[i]!.owner === owner) this.#waiting.splice(i, 1);
    }
    for (const entry of [...this.#held.values()]) {
      if (entry.owner === owner) this.#free(entry);
    }
  }

  #grant(entry: LockEntry): void {
    this.#held.set(entry.name, entry);
    // Granted in a later task, as in browsers.
    setTimeout(() => this.#run(entry, { name: entry.name }), this.grantDelay);
  }

  #run(entry: LockEntry, lock: unknown): void {
    let result: unknown;
    try {
      result = entry.grant(lock);
    } catch (error) {
      if (lock !== null) this.#free(entry);
      entry.fail(error);
      return;
    }
    if (lock === null) {
      entry.settle(result);
      return;
    }
    Promise.resolve(result).then(
      (value) => {
        this.#free(entry);
        entry.settle(value);
      },
      (error: unknown) => {
        this.#free(entry);
        entry.fail(error);
      }
    );
  }

  #free(entry: LockEntry): void {
    if (this.#held.get(entry.name) !== entry) return;
    this.#held.delete(entry.name);
    const i = this.#waiting.findIndex((e) => e.name === entry.name);
    if (i < 0) return;
    const [next] = this.#waiting.splice(i, 1);
    this.#grant(next!);
  }
}

export interface FakeFrame {
  readonly localName: 'iframe';
  readonly shadowRoot: null;
  readonly contentWindow: unknown;
  /** The element's attributes (they stay across the frame's reloads). */
  readonly attributes: Map<string, string>;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  remove(): void;
}

/**
 * One browsing context (tab, popup or frame). `host` is the object a page
 * of it sees as `window`; other windows hold views of it from `refFor`.
 */
export class FakeWindow extends Target {
  readonly world: World;
  readonly origin: string;
  readonly opener: unknown;
  readonly parent: unknown;
  /** The window this frame is in (undefined for a tab or popup). */
  readonly parentWindow: FakeWindow | undefined;
  readonly name: string;
  /** Opened by script: it may close itself. */
  readonly scripted: boolean;
  closed = false;
  /** Gone without `pagehide` (a crash): nothing more runs. */
  crashed = false;
  url: string;
  /** The tab's session storage (shared with its frames). */
  readonly tabStorage: TabStorage;
  readonly frames: FakeWindow[] = [];
  readonly #views = new Map<FakeWindow, object>();
  /** Pages loaded in this window, counting reloads. */
  pages = 0;
  readonly #frameOf = new Map<FakeWindow, FakeFrame>();
  readonly frameElements: FakeFrame[] = [];
  readonly #partition: string | undefined;
  readonly navigator: { locks?: object } = {};
  /**
   * How the current page was loaded (`PerformanceNavigationTiming.type`):
   * `navigate` for a new window's first page and a navigation, `reload`
   * for a reload (also one after a crash).
   */
  navigation: 'navigate' | 'reload' | 'back_forward' = 'navigate';
  /** `history.length`: a new browsing context starts with one entry. */
  historyLength = 1;
  /** The current page was restored after the browser discarded the tab. */
  wasDiscarded = false;
  /** The `iframe` element this frame is in, as the frame sees it. */
  #element: FakeFrame | undefined;

  constructor(
    world: World,
    url: string,
    init: {
      opener?: FakeWindow;
      parent?: FakeWindow;
      scripted?: boolean;
      storage?: TabStorage;
      name?: string;
      /** Its storage partition, when not its origin's own (a third-party frame). */
      partition?: string;
    } = {}
  ) {
    super();
    this.world = world;
    this.url = url;
    this.origin = new URL(url).origin;
    this.opener = init.opener === undefined ? null : init.opener.refFor(this);
    this.parent = init.parent === undefined ? this : init.parent.refFor(this);
    this.parentWindow = init.parent;
    this.scripted = init.scripted ?? init.opener !== undefined;
    this.tabStorage =
      init.parent?.tabStorage ??
      init.storage ??
      init.opener?.tabStorage.copy() ??
      new TabStorage();
    this.name = init.name ?? '';
    this.#partition = init.partition;
    const locks = world.locksFor(this.origin, init.partition);
    if (locks !== undefined) this.navigator.locks = locks.view(this);
  }

  get sessionStorage(): FakeStorage {
    return this.tabStorage.area(this.origin);
  }

  get location(): { href: string; origin: string } {
    return { href: this.url, origin: this.origin };
  }

  get document(): {
    readonly nodeType: 9;
    readonly wasDiscarded: boolean;
    readonly prerendering: boolean;
    querySelectorAll(selector: string): FakeFrame[];
    addEventListener(type: string, listener: Listener): void;
    removeEventListener(type: string, listener: Listener): void;
  } {
    // One document per page (a new one at each load), as in a browser.
    if (this.#document === undefined) {
      const events = this.#documentEvents;
      // eslint-disable-next-line @typescript-eslint/no-this-alias
      const w = this;
      this.#document = {
        nodeType: 9,
        get wasDiscarded() {
          return w.wasDiscarded;
        },
        get prerendering() {
          return w.prerendering;
        },
        querySelectorAll: () => [...w.frameElements],
        addEventListener: (type, listener) =>
          events.addEventListener(type, listener),
        removeEventListener: (type, listener) =>
          events.removeEventListener(type, listener)
      };
    }
    return this.#document;
  }

  #document: FakeWindow['document'] | undefined;

  /** The page is being prerendered (`document.prerendering`). */
  prerendering = false;
  readonly #documentEvents = new Target();

  /** A prerendered page is shown (`prerenderingchange`). */
  activate(): void {
    this.prerendering = false;
    this.#documentEvents.dispatch('prerenderingchange', {});
  }

  get performance(): {
    getEntriesByType(type: string): { readonly type: string }[];
  } {
    return {
      getEntriesByType: (type) =>
        type === 'navigation' ? [{ type: this.navigation }] : []
    };
  }

  get history(): { readonly length: number } {
    return { length: this.historyLength };
  }

  /** `window.frameElement`: the element, to a frame of its embedder's origin. */
  get frameElement(): FakeFrame | null {
    const parent = this.parentWindow;
    if (parent === undefined || parent.origin !== this.origin) return null;
    return this.#element ?? null;
  }

  /** Set by the embedder when it creates the element. */
  inElement(element: FakeFrame): void {
    this.#element = element;
  }

  /**
   * How `viewer` sees this window: one stable object per viewer, so that
   * `event.source` equals the reference the receiver holds.
   */
  refFor(viewer: FakeWindow): object {
    if (viewer === this) return this;
    let view = this.#views.get(viewer);
    if (view === undefined) {
      view = viewOf(this, viewer);
      this.#views.set(viewer, view);
    }
    return view;
  }

  receive(
    sender: FakeWindow,
    data: unknown,
    options: string | WindowPostMessageOptions
  ): void {
    const targetOrigin =
      typeof options === 'string' ? options : (options.targetOrigin ?? '/');
    const ports = typeof options === 'string' ? [] : (options.transfer ?? []);
    if (this.closed) return;
    if (targetOrigin !== '*' && targetOrigin !== this.origin) return;
    const copy = structuredClone(data);
    const page = this.pages;
    setTimeout(() => {
      if (this.closed || this.crashed || this.pages !== page) return;
      const ref = { window: this, page };
      for (const port of ports) {
        if (port instanceof FakePort) port.owner = ref;
      }
      inPage(ref, () =>
        this.dispatch('message', {
          data: copy,
          origin: sender.origin,
          source: sender.refFor(this),
          ports
        })
      );
    }, 0);
  }

  /** Loads the page script registered for `url` (a new page of this window). */
  load(): void {
    this.#documentEvents.clear();
    this.#document = undefined;
    this.pages += 1;
    const script = this.world.script(this.url);
    inPage({ window: this, page: this.pages }, () => script?.(this));
  }

  /** `pagehide`, then the same URL loads again; `sessionStorage` stays. */
  reload(): void {
    this.unload();
    this.navigation = 'reload';
    this.load();
  }

  /** Goes to another URL in the same window (same origin). */
  navigate(url: string): void {
    this.unload();
    this.url = url;
    this.navigation = 'navigate';
    this.historyLength += 1;
    this.load();
  }

  /**
   * A prerendered navigation of this window to `url`: the next page loads
   * prerendered and `activate()` shows it. The current page's `pagehide`
   * comes first here; in a browser it comes at activation, and the next
   * page reads nothing before it is shown either way.
   */
  navigatePrerendered(url: string): void {
    this.unload();
    this.url = url;
    this.navigation = 'navigate';
    this.historyLength += 1;
    this.prerendering = true;
    this.load();
  }

  /**
   * `location.replace(url)`: another page in the same window, in place of
   * the current history entry (same origin).
   */
  replace(url: string): void {
    this.unload();
    this.url = url;
    this.navigation = 'navigate';
    this.load();
  }

  /**
   * Back (or forward) to `url`, a page not in the back/forward cache: it
   * loads again, as a `back_forward` navigation.
   */
  back(url: string): void {
    this.unload();
    this.url = url;
    this.navigation = 'back_forward';
    this.load();
  }

  /**
   * The page dies without `pagehide` (a crashed renderer, a discarded
   * tab), then the user reloads it (`discarded`: the browser restores it):
   * the window and its `sessionStorage` stay.
   */
  crashReload(discarded = false): void {
    this.clear();
    this.#endLocks();
    for (const frame of this.frames.splice(0)) frame.destroy();
    this.frameElements.length = 0;
    this.navigation = 'reload';
    this.wasDiscarded = discarded;
    this.load();
    this.wasDiscarded = false;
  }

  unload(persisted = false): void {
    this.dispatch('pagehide', { persisted });
    this.clear();
    this.#endLocks();
    for (const frame of this.frames.splice(0)) frame.destroy();
    this.frameElements.length = 0;
  }

  /**
   * The page goes into the back/forward cache (`pagehide` with
   * `persisted`); `thaw()` restores it. Its script state stays, and it
   * runs nothing meanwhile: the test does not drive it.
   */
  freeze(): void {
    this.dispatch('pagehide', { persisted: true });
  }

  thaw(): void {
    this.dispatch('pageshow', { persisted: true });
  }

  /** The page closes the window (`window.close()`). */
  close(): void {
    if (!this.scripted || this.parent !== this) return;
    this.closeFromOutside();
  }

  closeFromOutside(): void {
    if (this.closed) return;
    this.unload();
    this.closed = true;
  }

  /** Its parent's page went away, or its element was removed. */
  destroy(): void {
    this.closeFromOutside();
  }

  /** The window dies without `pagehide` (a crash or a killed process). */
  crash(): void {
    this.crashed = true;
    this.closed = true;
    this.clear();
    this.#endLocks();
  }

  #endLocks(): void {
    const locks = this.navigator.locks;
    if (locks === undefined) return;
    this.world.locksFor(this.origin, this.#partition)?.endPage(this);
  }

  /** `window.open(url)`: a popup whose opener is this window. */
  open(url: string | URL, name?: string, features?: string): object | null {
    const href = new URL(url, this.url).href;
    const noopener = (features ?? '').split(',').includes('noopener');
    const child = new FakeWindow(this.world, href, {
      ...(noopener ? { scripted: true } : { opener: this }),
      ...(name === undefined || name === '_blank' ? {} : { name })
    });
    this.world.windows.push(child);
    setTimeout(() => child.load(), 0);
    return noopener ? null : child.refFor(this);
  }

  /** Adds an `iframe` with `url`; returns its window as this page sees it. */
  frame(url: string, copyOf?: ReadonlyMap<string, string>): object {
    const child = new FakeWindow(this.world, new URL(url, this.url).href, {
      parent: this
    });
    this.world.windows.push(child);
    this.frames.push(child);
    const attributes = new Map<string, string>(copyOf);
    const element: FakeFrame = {
      localName: 'iframe',
      shadowRoot: null,
      contentWindow: child.refFor(this),
      attributes,
      getAttribute: (name) => attributes.get(name) ?? null,
      setAttribute: (name, value) => {
        attributes.set(name, value);
      },
      remove: () => {
        const i = this.frameElements.indexOf(element);
        if (i >= 0) this.frameElements.splice(i, 1);
        child.destroy();
      }
    };
    this.frameElements.push(element);
    this.#frameOf.set(child, element);
    child.inElement(element);
    child.load();
    return child.refFor(this);
  }

  /**
   * Adds an `iframe` before the frame at `index` (the frames after it move
   * one place on); returns its window as this page sees it.
   */
  frameBefore(index: number, url: string): object {
    const view = this.frame(url);
    const child = this.frames.pop();
    const element = this.frameElements.pop();
    if (child === undefined || element === undefined) return view;
    this.frames.splice(index, 0, child);
    this.frameElements.splice(index, 0, element);
    return view;
  }

  /**
   * Another `iframe` element made by `cloneNode()` from the frame at
   * `index`: its attributes (a `data-iwpc-frame` key among them) are
   * copied; the frame loads `url` as a new window. Inserted after it.
   */
  cloneFrame(index: number, url: string): object {
    const source = this.frameElements[index];
    return this.frame(url, source?.attributes);
  }

  /**
   * A duplicated tab: a copy of `sessionStorage`, no opener. Its page
   * loads as a navigation unless `navigation` says otherwise (what a
   * browser reports there was not measured).
   */
  duplicate(
    navigation: 'navigate' | 'reload' | 'back_forward' = 'navigate'
  ): FakeWindow {
    const copy = new FakeWindow(this.world, this.url, {
      storage: this.tabStorage.copy()
    });
    copy.historyLength = this.historyLength;
    copy.navigation = navigation;
    this.world.windows.push(copy);
    copy.load();
    return copy;
  }
}

/** `target` as `viewer` holds it (`window.opener`, `open()`'s result, …). */
function viewOf(target: FakeWindow, viewer: FakeWindow): object {
  return {
    postMessage(data: unknown, options: string | WindowPostMessageOptions) {
      target.receive(viewer, data, options);
    },
    close() {
      target.closeFromOutside();
    },
    get closed() {
      return target.closed;
    },
    /** `window.frames`, readable across origins. */
    get frames() {
      return target.frames.map((f) => f.refFor(viewer));
    },
    get parent() {
      return (target.parentWindow ?? target).refFor(viewer);
    },
    get location() {
      if (target.origin !== viewer.origin) throw new Error('cross-origin');
      return target.location;
    },
    get sessionStorage() {
      if (target.origin !== viewer.origin) throw new Error('cross-origin');
      return target.sessionStorage;
    }
  };
}

export class World {
  readonly windows: FakeWindow[] = [];
  readonly #scripts = new Map<string, PageScript>();
  /** Per origin and partition, when the world has Web Locks. */
  readonly #locks: Map<string, FakeLockManager> | undefined;

  constructor(options: { locks?: boolean } = {}) {
    this.#locks = options.locks === true ? new Map() : undefined;
    vi.stubGlobal('MessageChannel', FakeMessageChannel);
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  }

  locksFor(origin: string, partition?: string): FakeLockManager | undefined {
    if (this.#locks === undefined) return undefined;
    const key = `${partition ?? origin} ${origin}`;
    let manager = this.#locks.get(key);
    if (manager === undefined)
      this.#locks.set(key, (manager = new FakeLockManager()));
    return manager;
  }

  /** Registers what a page at `url` runs when it loads. */
  page(url: string, script: PageScript): void {
    this.#scripts.set(new URL(url).href, script);
  }

  script(url: string): PageScript | undefined {
    const u = new URL(url);
    u.search = '';
    return this.#scripts.get(u.href);
  }

  /** A tab the user opened (not by script: it cannot close itself). */
  tab(url: string): FakeWindow {
    const w = new FakeWindow(this, url, { scripted: false });
    this.windows.push(w);
    w.load();
    return w;
  }

  /**
   * The browser restarts and restores `tab` (session restore): the old
   * window ends (with `pagehide`, as at a browser quit), and a new window
   * gets a copy of its `sessionStorage` and history, loading its URL with
   * the navigation type `type` (engines differ: see `docs/DESIGN.md`).
   */
  restore(
    tab: FakeWindow,
    type: 'navigate' | 'reload' | 'back_forward' = 'back_forward'
  ): FakeWindow {
    tab.closeFromOutside();
    const w = new FakeWindow(this, tab.url, {
      scripted: false,
      storage: tab.tabStorage.copy()
    });
    w.historyLength = tab.historyLength;
    w.navigation = type;
    this.windows.push(w);
    w.load();
    return w;
  }

  /** A tab that loads `url` prerendered; `activate()` shows it. */
  prerendered(url: string): FakeWindow {
    const w = new FakeWindow(this, url, { scripted: false });
    w.prerendering = true;
    this.windows.push(w);
    w.load();
    return w;
  }

  /** Taps every session port message from now on (see {@link PortTap}). */
  tap(tap: PortTap | undefined): void {
    portTap = tap;
  }

  /** Session messages (port or channel) take `ms` to arrive from now on. */
  latency(ms: number): void {
    portLatency = ms;
  }

  dispose(): void {
    vi.unstubAllGlobals();
    channels.clear();
    portTap = undefined;
    portLatency = 0;
  }
}

/** The fake window as the `Window` type `createIwpc` takes. */
export function asWindow(w: FakeWindow): Window {
  return w as unknown as Window;
}
