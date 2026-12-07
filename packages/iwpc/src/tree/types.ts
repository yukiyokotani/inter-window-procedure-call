import type { ContractDefinition } from '../contract';
import type { Peer } from '../peer';

/**
 * A window's id in the tree: one per tab, kept in `sessionStorage` (so it
 * survives a reload); a duplicated tab gets a new one.
 */
export type WindowId = string;

/**
 * `'bound'`: the window closes when its parent's page ends for good (and
 * on its reload, unless `onParentReload: 'keep'`). `'detached'`: it does
 * not; it becomes a root when its parent goes.
 */
export type Lifetime = 'bound' | 'detached';

/** What a parent page's reload does to a bound child. */
export type ParentReloadPolicy = 'close' | 'keep';

/** Phase 1 of a close request, as `onCloseRequest` and close guards see it. */
export interface CloseRequest {
  /** The path (root first) of the window that asked. */
  readonly from: readonly WindowId[];
  /** Aborted when the request is let go (refused elsewhere, or its asker ended). */
  readonly signal: AbortSignal;
}

/** Return `false` (or throw) to refuse. Any refusal refuses the request. */
export type CloseGuard = (request: CloseRequest) => boolean | Promise<boolean>;

export interface CloseWindowOptions {
  /** Skip asking: close the window and its bound descendants. Default `false`. */
  readonly force?: boolean | undefined;
  /**
   * How long each window asked may take to answer; no answer is a refusal.
   * Default: each window's `closeRequestTimeout`.
   */
  readonly timeout?: number | undefined;
}

/**
 * `closed: true`: the whole closing set (the window and its bound
 * descendants) is gone. For a forced close whose window did not come back
 * in time: it is gone, or is told to close whenever it reconnects while
 * this page lives. `closed: false`: this request closed nothing.
 */
export type CloseResult =
  | { readonly closed: true }
  | {
      readonly closed: false;
      readonly reason: 'refused';
      /** The path of the window that refused (or did not answer in time). */
      readonly by: readonly WindowId[];
    }
  | {
      readonly closed: false;
      /**
       * `reloaded`: the window loaded a new page before the request was
       * decided (not forced only); `gone`: it ended, or was not connected;
       * `released`: the edge to it was released (`peer.close()`) before the
       * request was decided; `unreachable`: its connection stayed down for
       * the give-up time (its page may still live).
       */
      readonly reason: 'reloaded' | 'gone' | 'released' | 'unreachable';
    };

/** A connected child of this window. */
export interface ChildInfo {
  readonly windowId: WindowId;
  readonly lifetime: Lifetime;
  readonly peer: Peer<ContractDefinition>;
}

/** One window of a {@link Iwpc.tree} snapshot. */
export interface WindowNode {
  readonly windowId: WindowId | undefined;
  readonly lifetime: Lifetime | 'root';
  /**
   * `connected`: it answered; `reconnecting`: its connection is down (it
   * may be reloading); `unresponsive`: connected but no answer in time.
   */
  readonly state: 'connected' | 'reconnecting' | 'unresponsive';
  readonly children: readonly WindowNode[];
}

/**
 * A child that this tab opened with `onParentReload: 'keep'`, as the next
 * page of this tab sees it: `iwpc.adopt(windowId, …)` connects to it again.
 */
export interface KeptWindow {
  readonly windowId: WindowId;
  readonly lifetime: Lifetime;
  /** The URL it was opened with. */
  readonly url: string;
}
