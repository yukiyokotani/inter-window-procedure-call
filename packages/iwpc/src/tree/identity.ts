import type { ParentLink } from '../core/tree/types';
/**
 * Which window a page shows (the tree's window id), and the state the
 * window keeps across its pages (the edge to its parent, its kept
 * children). The decision table is in `docs/DESIGN.md` ("Window identity").
 *
 * A page takes a stored id over only on positive evidence that it belongs
 * to this window:
 *
 * - Primary, where Web Locks exist: no live page holds the window's lock
 *   (`iwpc:window:<id>`), asked with a grace (a previous page's release
 *   may land after the next page asks). Held by another page: this page is
 *   a copy (a duplicated tab, a popup with a copy of the storage, a cloned
 *   frame) and takes a new id under its own key.
 * - Secondary, which decides alone without Web Locks and vetoes the
 *   primary: the previous page handed the id over at `pagehide` not long
 *   ago, or the page was reloaded after a crash and the window was alive
 *   not long ago; and a popup's opener does not show the same id.
 *
 * Storage: `iwpc:tree:slot:<place>` names the window a place shows (the
 * tab, a frame element, a frame's index path) with its hand-over and the
 * last time a page of it was alive; `iwpc:tree:window:<id>:<part>` holds
 * that window's state. A copy writes under its own id, so it never
 * changes the state of the window it was copied from.
 */
import { createEpoch } from '../wire';
import { WindowLock } from './lock';
import type { Lifetime, WindowId } from './types';

/** A child this page opened with `onParentReload: 'keep'`, kept across its reload. */
export interface KeptChild {
  readonly windowId: WindowId;
  readonly lifetime: Lifetime;
  readonly adoptTimeout: number;
  /** The URL it was opened with (so the new page can tell what it is). */
  readonly url: string;
  readonly origin: string;
  /** `noopener` children: the channel and connection id to listen on again. */
  readonly channel?: string | undefined;
  readonly connectionId?: string | undefined;
}

/** What a `ParentLink` persisted for the next page carries besides the link. */
export interface StoredParent {
  readonly link: ParentLink;
  readonly adoptTimeout: number;
  readonly path: readonly WindowId[];
}

export const DEFAULT_ADOPT_TIMEOUT = 10_000;
/**
 * How often a live page notes that its window is alive (the crash path),
 * while the window has state to take over (a parent link, kept children):
 * an instance with none keeps no timer.
 */
export const STAMP_INTERVAL = 2_000;
/** How long the window lock is waited for before the page counts as a copy. */
export const WINDOW_LOCK_GRACE = 1_000;
const SLOT = 'iwpc:tree:slot:';
const WINDOW = 'iwpc:tree:window:';
/** Frame slots not alive for this long are removed. */
const SLOT_GC_AGE = 3_600_000;
const MAX_SLOTS = 64;
/** At most this many kept children per window (#92, finding 3). */
const MAX_KEPT = 64;
const MAX_ID = 128;
const MAX_LIST = 256;
const MAX_DELAY = 2_147_483_647;

const isString = (x: unknown): x is string => typeof x === 'string';
const isId = (x: unknown): x is string =>
  typeof x === 'string' && x !== '' && x.length <= MAX_ID;
const isPath = (x: unknown): x is readonly string[] =>
  Array.isArray(x) && x.length <= MAX_LIST && x.every(isId);
const duration = (x: unknown): number | undefined =>
  typeof x === 'number' && x > 0 ? Math.min(x, MAX_DELAY) : undefined;
const time = (x: unknown): number | undefined =>
  typeof x === 'number' && Number.isFinite(x) ? x : undefined;

// ---------------------------------------------------------------------------
// Storage. Every access may throw (opaque origins, storage disabled): the
// tree then works for this page only.

interface Backing {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  keys(): readonly string[];
}

function sessionBacking(host: Window): Backing {
  const area = (): Storage | undefined => {
    try {
      return host.sessionStorage;
    } catch {
      return undefined;
    }
  };
  return {
    get(key) {
      try {
        const raw = area()?.getItem(key);
        return raw === null || raw === undefined
          ? undefined
          : (JSON.parse(raw) as unknown);
      } catch {
        return undefined;
      }
    },
    set(key, value) {
      try {
        if (value === undefined) area()?.removeItem(key);
        else area()?.setItem(key, JSON.stringify(value));
      } catch {
        // Not persisted: a reload starts this window as a new one.
      }
    },
    keys() {
      try {
        const storage = area();
        if (storage === undefined) return [];
        const keys: string[] = [];
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (key !== null) keys.push(key);
        }
        return keys;
      } catch {
        return [];
      }
    }
  };
}

/** A window whose place cannot be found again: nothing outlives its page. */
function memoryBacking(): Backing {
  const map = new Map<string, unknown>();
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      if (value === undefined) map.delete(key);
      else map.set(key, value);
    },
    keys: () => [...map.keys()]
  };
}

/** What a place's slot holds. */
interface Slot {
  readonly windowId: WindowId;
  /** `Date.now()` at the last `pagehide` that handed the window over. */
  readonly handoff?: number | undefined;
  /** `Date.now()` when a page of the window was last known alive. */
  readonly seen?: number | undefined;
}

function readSlot(backing: Backing, place: string): Slot | undefined {
  const value = backing.get(SLOT + place) as Partial<Slot> | undefined;
  if (typeof value !== 'object' || value === null || !isId(value.windowId))
    return undefined;
  return {
    windowId: value.windowId,
    handoff: time(value.handoff),
    seen: time(value.seen)
  };
}

function readParentOf(
  backing: Backing,
  windowId: WindowId
): StoredParent | undefined {
  const value = backing.get(`${WINDOW}${windowId}:parent`) as
    | Partial<StoredParent>
    | undefined;
  const link = value?.link;
  if (
    link === undefined ||
    !['none', 'up', 'waiting', 'lost'].includes(link.status) ||
    typeof link.bound !== 'boolean' ||
    (link.policy !== 'close' && link.policy !== 'keep') ||
    duration(value?.adoptTimeout) === undefined ||
    !isPath(value?.path)
  ) {
    return undefined;
  }
  return {
    link,
    adoptTimeout: duration(value?.adoptTimeout) ?? DEFAULT_ADOPT_TIMEOUT,
    path: value?.path ?? []
  };
}

function readKeptOf(backing: Backing, windowId: WindowId): KeptChild[] {
  const value = backing.get(`${WINDOW}${windowId}:kept`);
  if (!Array.isArray(value)) return [];
  return value.filter(
    (k): k is KeptChild =>
      typeof k === 'object' &&
      k !== null &&
      isId((k as KeptChild).windowId) &&
      isString((k as KeptChild).origin) &&
      isString((k as KeptChild).url) &&
      ((k as KeptChild).lifetime === 'bound' ||
        (k as KeptChild).lifetime === 'detached') &&
      duration((k as KeptChild).adoptTimeout) !== undefined
  );
}

/** How long a window's next page may take it over: its longest adopt timeout. */
function lifetimeOf(backing: Backing, windowId: WindowId): number {
  let longest = DEFAULT_ADOPT_TIMEOUT;
  const parent = readParentOf(backing, windowId);
  if (parent !== undefined) longest = Math.max(longest, parent.adoptTimeout);
  for (const kept of readKeptOf(backing, windowId))
    longest = Math.max(longest, kept.adoptTimeout);
  return longest;
}

// ---------------------------------------------------------------------------
// Places

/** Where a window's slot is found. */
interface Place {
  /** `top`, a frame element (`element`), a frame's index path (`index`). */
  readonly kind: 'top' | 'element' | 'index';
  readonly key: string;
  readonly backing: Backing;
  /** A new slot for a copy that found this place taken. */
  readonly fresh: () => Place;
}

export const FRAME_ATTRIBUTE = 'data-iwpc-frame';

/**
 * A tab's `sessionStorage` is shared by its same-origin frames: each frame
 * keeps its own slot. A same-origin frame keys it on its `iframe` element
 * (a `data-iwpc-frame` attribute it sets there): the element stays across
 * the frame's reloads, and a new element is a new window whatever its
 * place. A frame that cannot reach its element (another origin than its
 * embedder) keys it on its index path from the top; a place can be taken
 * by another frame, so such a frame takes its state back only on a
 * reload. A frame that cannot read its place keeps nothing.
 */
function placeOf(host: Window): Place {
  const memory = (): Place => ({
    kind: 'index',
    key: `memory:${createEpoch()}`,
    backing: memoryBacking(),
    fresh: memory
  });
  const session = sessionBacking(host);
  try {
    if (host.parent === host) {
      // A tab's storage is its own (a duplicate or a popup has a copy): a
      // copy keeps its new id under the same key, in its own copy.
      const top = (): Place => ({
        kind: 'top',
        key: 'top',
        backing: session,
        fresh: top
      });
      return top();
    }
  } catch {
    return memory();
  }
  try {
    // Only where the embedder is of this origin: WebKit reports a reach
    // into another origin's document as an error even when it is caught.
    const ancestors = (host.location as { ancestorOrigins?: DOMStringList })
      .ancestorOrigins;
    const embedder = ancestors === undefined ? undefined : ancestors[0];
    // `self.origin`: "null" in a sandboxed frame, whatever its URL.
    const own = (host as { origin?: string }).origin ?? host.location.origin;
    if (embedder !== undefined && embedder !== own)
      throw new Error('cross-origin');
    const element = host.frameElement as {
      getAttribute(name: string): string | null;
      setAttribute(name: string, value: string): void;
    } | null;
    if (element !== null && element !== undefined) {
      const at = (key: string): Place => ({
        kind: 'element',
        key: `frame:${key}`,
        backing: session,
        fresh: () => {
          const next = createEpoch();
          element.setAttribute(FRAME_ATTRIBUTE, next);
          return at(next);
        }
      });
      const key = element.getAttribute(FRAME_ATTRIBUTE);
      if (isId(key)) return at(key);
      const next = createEpoch();
      element.setAttribute(FRAME_ATTRIBUTE, next);
      return at(next);
    }
  } catch {
    // Not reachable: the index path below.
  }
  const path: number[] = [];
  try {
    let w: Window = host;
    for (let depth = 0; depth < 64; depth++) {
      const parent = w.parent;
      if (parent === w) break;
      let index = -1;
      for (let i = 0; i < parent.frames.length; i++) {
        if (parent.frames[i] === w) {
          index = i;
          break;
        }
      }
      if (index < 0) return memory();
      path.unshift(index);
      w = parent;
    }
  } catch {
    return memory();
  }
  return {
    kind: 'index',
    key: `index:${path.join('.')}`,
    backing: session,
    fresh: memory
  };
}

// ---------------------------------------------------------------------------
// Evidence

/** `PerformanceNavigationTiming.type` of this page, when the browser says. */
function navigationType(host: Window): string | undefined {
  try {
    const entry = host.performance?.getEntriesByType?.('navigation')[0] as
      | { readonly type?: unknown }
      | undefined;
    return typeof entry?.type === 'string' ? entry.type : undefined;
  } catch {
    return undefined;
  }
}

function discarded(host: Window): boolean {
  try {
    return (host.document as { wasDiscarded?: boolean }).wasDiscarded === true;
  } catch {
    return false;
  }
}

/** The page was reloaded (by the user, after a crash, or a discarded tab). */
function reloaded(host: Window): boolean {
  return navigationType(host) === 'reload' || discarded(host);
}

/** The first document of a new top-level browsing context (a popup, a new tab). */
function newContext(host: Window): boolean {
  try {
    return (
      navigationType(host) === 'navigate' &&
      host.history.length <= 1 &&
      !discarded(host)
    );
  } catch {
    return false;
  }
}

/**
 * A popup gets a copy of its opener's `sessionStorage`: it is a copy if
 * the opener shows the same window. An opener that is closed, or now on
 * another origin, cannot be asked: `strict` says what to conclude then.
 */
function copyOfOpener(
  host: Window,
  place: Place,
  windowId: WindowId,
  strict: boolean
): boolean {
  if (place.kind !== 'top') return false;
  let opener: Window | null;
  try {
    opener = host.opener as Window | null;
  } catch {
    return false;
  }
  if (opener === null || opener === undefined) return false;
  let closed: boolean;
  try {
    closed = opener.closed;
  } catch {
    closed = true;
  }
  if (closed) return strict;
  let theirs: Backing;
  try {
    // Throws for another origin.
    if (typeof opener.sessionStorage !== 'object') return strict;
    theirs = sessionBacking(opener);
  } catch {
    return strict;
  }
  return readSlot(theirs, 'top')?.windowId === windowId;
}

// ---------------------------------------------------------------------------
// The page's identity

/**
 * This page's identity, shared by every instance created in it (React's
 * StrictMode creates, disposes and creates again; a page may run two):
 * taken once per page, and the stored parent link has one owner.
 */
export interface PageIdentity {
  /** The window this page shows; provisional until `confirmed`. */
  readonly windowId: WindowId;
  /** This page took the window's id and state from its previous page. */
  readonly inherited: boolean;
  /** The window lock answered: the id is this page's. */
  readonly confirmed: boolean;
  /** The instance that keeps the parent link (resumes and stores it). */
  parentOwner: object | undefined;
  /** Instances to tell once confirmed (`false`: the id changed). */
  readonly waiters: Set<(kept: boolean) => void>;
  readParent(): StoredParent | undefined;
  writeParent(value: StoredParent | undefined): void;
  readKept(): KeptChild[];
  writeKept(kept: readonly KeptChild[]): void;
  /** `pagehide`: the window's next page may take the id over. */
  handOff(persisted: boolean): void;
  /** `pageshow` with `persisted`: this page shows the window again. */
  takeBack(): void;
  /**
   * An instance of the page uses the identity until the returned function
   * is called: the window is noted alive while one does.
   */
  use(): () => void;
}

const PAGES = new WeakMap<object, Identity>();

/** This page's identity: taken by the first instance of the page. */
export function pageIdentity(host: Window): PageIdentity {
  const page = documentOf(host);
  let identity = PAGES.get(page);
  if (identity === undefined) {
    identity = new Identity(host, page);
    PAGES.set(page, identity);
  }
  return identity;
}

/**
 * The page: its document (a window object may outlive its first document,
 * and a page that dies without `pagehide` leaves nothing to clear).
 */
function documentOf(host: Window): object {
  try {
    return (host.document as object | null) ?? host;
  } catch {
    return host;
  }
}

class Identity implements PageIdentity {
  readonly #host: Window;
  readonly #page: object;
  #place: Place | undefined;
  /**
   * The id this page shows: until the window lock answers, a fresh id of
   * no other window (#92 round 4, F7); then the claimed one.
   */
  #windowId: WindowId = createEpoch();
  /** The id this page claims, and whether it takes the window's state over. */
  #candidate: WindowId = this.#windowId;
  #claimInherit = false;
  /** Claims so far: an answer for an abandoned one is dropped. */
  #claimNumber = 0;
  #inherited = false;
  #confirmed = false;
  /** A claim is waiting for the window lock. */
  #claiming = false;
  readonly #lock: WindowLock;
  #stamp: ReturnType<typeof setInterval> | undefined;
  #users = 0;
  #shown = false;
  parentOwner: object | undefined;
  readonly waiters = new Set<(kept: boolean) => void>();

  constructor(host: Window, page: object) {
    this.#host = host;
    this.#page = page;
    this.#lock = new WindowLock(host);
    // A prerendered page shows no window yet: it claims nothing (and its
    // storage is not the tab's) until it is shown.
    if (prerendering(host)) {
      const activate = (): void => {
        host.document.removeEventListener('prerenderingchange', activate);
        this.#take();
      };
      host.document.addEventListener('prerenderingchange', activate);
    } else {
      this.#take();
    }
  }

  get windowId(): WindowId {
    return this.#windowId;
  }

  get inherited(): boolean {
    return this.#inherited;
  }

  get confirmed(): boolean {
    return this.#confirmed;
  }

  readParent(): StoredParent | undefined {
    if (!this.#confirmed || this.#place === undefined) return undefined;
    return readParentOf(this.#place.backing, this.#windowId);
  }

  writeParent(value: StoredParent | undefined): void {
    if (!this.#confirmed || this.#place === undefined) return;
    this.#place.backing.set(`${WINDOW}${this.#windowId}:parent`, value);
    this.#stamping();
  }

  readKept(): KeptChild[] {
    if (!this.#confirmed || this.#place === undefined) return [];
    return readKeptOf(this.#place.backing, this.#windowId);
  }

  writeKept(kept: readonly KeptChild[]): void {
    if (!this.#confirmed || this.#place === undefined) return;
    this.#place.backing.set(
      `${WINDOW}${this.#windowId}:kept`,
      kept.length === 0 ? undefined : kept.slice(-MAX_KEPT)
    );
    this.#stamping();
  }

  use(): () => void {
    this.#users += 1;
    this.#stamping();
    let used = true;
    return () => {
      if (!used) return;
      used = false;
      this.#users -= 1;
      this.#stamping();
    };
  }

  handOff(persisted: boolean): void {
    this.#shown = false;
    this.#stamping();
    // Also before the window lock answered: the next page asks it again.
    const place = this.#place;
    if (place !== undefined) {
      const now = Date.now();
      place.backing.set(SLOT + place.key, {
        windowId: this.#confirmed ? this.#windowId : this.#candidate,
        handoff: now,
        seen: now
      });
    }
    // A claim still waiting is abandoned: `takeBack()` asks again (F1).
    if (this.#claiming) {
      this.#claiming = false;
      this.#claimNumber += 1;
    }
    // The window's next page takes the lock (this page may stay in the cache).
    this.#lock.release();
    // The next page of this document takes its identity anew.
    if (!persisted) PAGES.delete(this.#page);
  }

  takeBack(): void {
    const place = this.#place;
    if (place === undefined || this.#claiming) return;
    if (this.#confirmed) {
      this.#candidate = this.#windowId;
      this.#claimInherit = true;
    }
    this.#confirmed = false;
    this.#claim(place, this.#candidate, this.#claimInherit);
  }

  /** Decides the window id from the stored slot (the secondary evidence). */
  #take(): void {
    const host = this.#host;
    const place = placeOf(host);
    const slot = readSlot(place.backing, place.key);
    const now = Date.now();
    let candidate: WindowId | undefined;
    if (slot !== undefined) {
      const lifetime = lifetimeOf(place.backing, slot.windowId);
      const within = (at: number | undefined, slack = 0): boolean =>
        at !== undefined && now - at >= 0 && now - at <= lifetime + slack;
      const handedOver = within(slot.handoff);
      const crashed = reloaded(host) && within(slot.seen, 2 * STAMP_INTERVAL);
      const evidence =
        place.kind === 'index'
          ? reloaded(host) && handedOver
          : handedOver || crashed;
      // A copy of the opener's storage: never. An opener that cannot be
      // asked vetoes what a copy could look like (a first document, or a
      // reload with no hand-over).
      if (
        evidence &&
        !copyOfOpener(
          host,
          place,
          slot.windowId,
          newContext(host) || !handedOver
        )
      ) {
        candidate = slot.windowId;
      }
      // The hand-over is taken (another page of this storage cannot).
      if (slot.handoff !== undefined)
        place.backing.set(SLOT + place.key, { ...slot, handoff: undefined });
    }
    if (candidate !== undefined) {
      this.#place = place;
      this.#claim(place, candidate, true);
      return;
    }
    // No evidence: a new window. Another window's slot is not overwritten
    // (a cloned frame element, a frame now at another frame's index).
    const taken =
      slot !== undefined &&
      (place.kind === 'element' ||
        (place.kind === 'index' &&
          slot.seen !== undefined &&
          now - slot.seen <= 2 * STAMP_INTERVAL));
    this.#place = taken ? place.fresh() : place;
    this.#windowId = createEpoch();
    // The place is taken from now on (a frame cloned before the lock
    // answers finds it so).
    this.#note();
    this.#claim(this.#place, this.#windowId, false);
  }

  /**
   * The primary evidence: the window lock, with a grace. Held by a live
   * page: this page is a copy, takes a new id under a new slot, and keeps
   * nothing of the window's state.
   */
  #claim(place: Place, windowId: WindowId, inherit: boolean): void {
    this.#claiming = true;
    this.#candidate = windowId;
    this.#claimInherit = inherit;
    const number = ++this.#claimNumber;
    this.#lock.hold(windowId, WINDOW_LOCK_GRACE, (ours) => {
      if (number !== this.#claimNumber) return;
      this.#claiming = false;
      let kept = ours;
      if (ours) {
        this.#place = place;
        this.#windowId = windowId;
        this.#inherited = inherit || this.#inherited;
      } else {
        this.#place = place.fresh();
        this.#windowId = createEpoch();
        this.#candidate = this.#windowId;
        this.#claimInherit = false;
        this.#inherited = false;
        kept = false;
        this.#lock.hold(this.#windowId, WINDOW_LOCK_GRACE, () => {});
      }
      this.#confirmed = true;
      this.#alive();
      this.#collect();
      for (const waiter of [...this.waiters]) waiter(kept);
    });
  }

  /** Notes that the window is alive, now and (while used) every `STAMP_INTERVAL`. */
  #alive(): void {
    this.#shown = true;
    this.#note();
    this.#stamping();
  }

  #note(): void {
    const place = this.#place;
    if (place === undefined) return;
    place.backing.set(SLOT + place.key, {
      windowId: this.#windowId,
      seen: Date.now()
    });
  }

  #stamping(): void {
    const on =
      this.#shown &&
      this.#users > 0 &&
      ((this.readParent()?.link.status ?? 'none') !== 'none' ||
        this.readKept().length > 0);
    if (on && this.#stamp === undefined) {
      this.#stamp = setInterval(() => this.#note(), STAMP_INTERVAL);
    } else if (!on && this.#stamp !== undefined) {
      clearInterval(this.#stamp);
      this.#stamp = undefined;
    }
  }

  /**
   * Removes what no window will read again: the state of ids no slot
   * names, and frame slots not alive for an hour (or past `MAX_SLOTS`)
   * whose window lock is free.
   */
  #collect(): void {
    const place = this.#place;
    if (place === undefined) return;
    const backing = place.backing;
    const keys = backing.keys();
    const slots = keys
      .filter((key) => key.startsWith(SLOT))
      .map((key) => ({ key, slot: readSlot(backing, key.slice(SLOT.length)) }));
    const named = new Set<string>([this.#windowId]);
    for (const { slot } of slots)
      if (slot !== undefined) named.add(slot.windowId);
    for (const key of keys) {
      if (!key.startsWith(WINDOW)) continue;
      const id = key.slice(WINDOW.length, key.lastIndexOf(':'));
      if (!named.has(id)) backing.set(key, undefined);
    }
    const now = Date.now();
    const frames = slots
      .filter(({ key }) => key !== SLOT + 'top' && key !== SLOT + place.key)
      .map(({ key, slot }) => ({
        key,
        windowId: slot?.windowId,
        last: Math.max(slot?.seen ?? 0, slot?.handoff ?? 0)
      }))
      .sort((x, y) => x.last - y.last);
    const old = frames.filter(
      (f, i) =>
        f.windowId === undefined ||
        now - f.last > SLOT_GC_AGE ||
        frames.length - i > MAX_SLOTS
    );
    if (old.length === 0) return;
    void this.#lock.heldIds().then((held) => {
      for (const f of old) {
        if (f.windowId !== undefined && held?.has(f.windowId) === true)
          continue;
        backing.set(f.key, undefined);
      }
    });
  }
}

function prerendering(host: Window): boolean {
  try {
    return (host.document as { prerendering?: boolean }).prerendering === true;
  } catch {
    return false;
  }
}
