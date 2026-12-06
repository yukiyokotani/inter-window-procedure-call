import { onScopeDispose, shallowRef, toValue, watch } from 'vue';
import type { MaybeRefOrGetter, ShallowRef } from 'vue';

import type { Source } from '../binding';

/** No DOM: a server render. Nothing is created or subscribed to there. */
export const isServer = (): boolean => typeof window === 'undefined';

/**
 * A ref that follows the source made from `input`, for as long as the
 * current scope lives: `fallback` while `input` is `null` or `undefined`
 * (and on the server), the source's snapshot otherwise. When `input`
 * changes, the previous source is unsubscribed and a new one is made.
 */
export function useSource<I, T>(
  input: MaybeRefOrGetter<I | null | undefined>,
  toSource: (input: I) => Source<T>,
  fallback: T
): Readonly<ShallowRef<T>> {
  const value = shallowRef(fallback);
  if (isServer()) return value;
  let off: (() => void) | undefined;
  const follow = (current: I | null | undefined): void => {
    off?.();
    off = undefined;
    if (current === null || current === undefined) {
      value.value = fallback;
      return;
    }
    const source = toSource(current);
    off = source.subscribe(() => {
      value.value = source.get();
    });
    value.value = source.get();
  };
  // `sync`: the ref never lags behind its input by a tick.
  watch(() => toValue(input), follow, { immediate: true, flush: 'sync' });
  onScopeDispose(() => {
    off?.();
    off = undefined;
  });
  return value;
}
