import { readable } from 'svelte/store';
import type { Readable } from 'svelte/store';

import type { Source } from '../binding';

/** A value, or a store of it. */
export type MaybeReadable<T> = T | Readable<T>;

/** No DOM: a server render. Nothing is created or subscribed to there. */
export const isServer = (): boolean => typeof window === 'undefined';

const isReadable = <T>(input: MaybeReadable<T>): input is Readable<T> =>
  typeof (input as { subscribe?: unknown } | null | undefined)?.subscribe ===
  'function';

/**
 * Calls `run` with the value of `input` now and after every change (once,
 * for a plain value); returns an unsubscribe function. None of the values
 * these stores take has a `subscribe` method of its own.
 */
export function follow<T>(
  input: MaybeReadable<T>,
  run: (value: T) => void
): () => void {
  if (isReadable(input)) return input.subscribe(run);
  run(input);
  return () => {};
}

/**
 * A store that follows the source made from `input` while it has a
 * subscriber: `fallback` while `input` is `null` or `undefined` (and on the
 * server), the source's snapshot otherwise. When `input` changes, the
 * previous source is unsubscribed and a new one is made. The source of the
 * latest input is kept between subscriptions, so a new first subscriber
 * starts from its last snapshot.
 */
export function sourceStore<I, T>(
  input: MaybeReadable<I | null | undefined>,
  toSource: (input: I) => Source<T>,
  fallback: T
): Readable<T> {
  let latest: { readonly input: I; readonly source: Source<T> } | undefined;
  return readable(fallback, (set) => {
    if (isServer()) return;
    let off: (() => void) | undefined;
    const offInput = follow(input, (current) => {
      off?.();
      off = undefined;
      if (current === null || current === undefined) {
        latest = undefined;
        set(fallback);
        return;
      }
      if (latest?.input !== current) {
        latest = { input: current, source: toSource(current) };
      }
      const { source } = latest;
      off = source.subscribe(() => set(source.get()));
      set(source.get());
    });
    return () => {
      offInput();
      off?.();
    };
  });
}
