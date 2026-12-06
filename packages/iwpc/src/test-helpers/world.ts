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

class FakePort extends Target {
  other: FakePort | undefined;
  #started = false;
  #closed = false;
  readonly #queue: unknown[] = [];
  start(): void {
    this.#started = true;
    for (const data of this.#queue.splice(0))
      this.dispatch('message', { data });
  }
  postMessage(data: unknown): void {
    const other = this.other;
    if (this.#closed || other === undefined) return;
    for (const message of portTap === undefined ? [data] : portTap(data)) {
      const copy = structuredClone(message);
      setTimeout(() => other.receive(copy), 0);
    }
  }
  receive(data: unknown): void {
    if (this.#closed) return;
    if (this.#started) this.dispatch('message', { data });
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
  constructor(name: string) {
    super();
    this.#name = name;
    let set = channels.get(name);
    if (set === undefined) channels.set(name, (set = new Set()));
    set.add(this);
  }
  postMessage(data: unknown): void {
    if (this.#closed) return;
    const messages = portTap === undefined ? [data] : portTap(data);
    for (const other of channels.get(this.#name) ?? []) {
      if (other === this) continue;
      for (const message of messages) {
        const copy = structuredClone(message);
        setTimeout(() => {
          if (!other.#closed) other.dispatch('message', { data: copy });
        }, 0);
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

export interface FakeFrame {
  readonly localName: 'iframe';
  readonly shadowRoot: null;
  readonly contentWindow: unknown;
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
  readonly navigator = {};

  constructor(
    world: World,
    url: string,
    init: {
      opener?: FakeWindow;
      parent?: FakeWindow;
      scripted?: boolean;
      storage?: TabStorage;
      name?: string;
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
  }

  get sessionStorage(): FakeStorage {
    return this.tabStorage.area(this.origin);
  }

  get location(): { href: string; origin: string } {
    return { href: this.url, origin: this.origin };
  }

  get document(): {
    readonly nodeType: 9;
    querySelectorAll(selector: string): FakeFrame[];
  } {
    return { nodeType: 9, querySelectorAll: () => [...this.frameElements] };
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
      this.dispatch('message', {
        data: copy,
        origin: sender.origin,
        source: sender.refFor(this),
        ports
      });
    }, 0);
  }

  /** Loads the page script registered for `url` (a new page of this window). */
  load(): void {
    this.pages += 1;
    this.world.script(this.url)?.(this);
  }

  /** `pagehide`, then the same URL loads again; `sessionStorage` stays. */
  reload(): void {
    this.unload();
    this.load();
  }

  /** Goes to another URL in the same window (same origin). */
  navigate(url: string): void {
    this.unload();
    this.url = url;
    this.load();
  }

  unload(persisted = false): void {
    this.dispatch('pagehide', { persisted });
    this.clear();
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
  frame(url: string): object {
    const child = new FakeWindow(this.world, new URL(url, this.url).href, {
      parent: this
    });
    this.world.windows.push(child);
    this.frames.push(child);
    const element: FakeFrame = {
      localName: 'iframe',
      shadowRoot: null,
      contentWindow: child.refFor(this),
      remove: () => {
        const i = this.frameElements.indexOf(element);
        if (i >= 0) this.frameElements.splice(i, 1);
        child.destroy();
      }
    };
    this.frameElements.push(element);
    this.#frameOf.set(child, element);
    child.load();
    return child.refFor(this);
  }

  /** A duplicated tab: a copy of `sessionStorage`, no opener. */
  duplicate(): FakeWindow {
    const copy = new FakeWindow(this.world, this.url, {
      storage: this.tabStorage.copy()
    });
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
    }
  };
}

export class World {
  readonly windows: FakeWindow[] = [];
  readonly #scripts = new Map<string, PageScript>();

  constructor() {
    vi.stubGlobal('MessageChannel', FakeMessageChannel);
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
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

  /** Taps every session port message from now on (see {@link PortTap}). */
  tap(tap: PortTap | undefined): void {
    portTap = tap;
  }

  dispose(): void {
    vi.unstubAllGlobals();
    channels.clear();
    portTap = undefined;
  }
}

/** The fake window as the `Window` type `createIwpc` takes. */
export function asWindow(w: FakeWindow): Window {
  return w as unknown as Window;
}
