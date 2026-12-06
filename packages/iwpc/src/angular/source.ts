import {
  PLATFORM_ID,
  computed,
  effect,
  inject,
  signal,
  untracked
} from '@angular/core';
import type { Signal } from '@angular/core';

import type { Source } from '../binding';

/** A value, or a signal (or any function) that returns it. */
export type MaybeSignal<T> = T | (() => T);

/** Reads a `MaybeSignal`. None of the values these functions take is a function. */
export const read = <T>(input: MaybeSignal<T>): T =>
  typeof input === 'function' ? (input as () => T)() : input;

/**
 * Whether this injection context is in a browser. On the server nothing is
 * created or subscribed to (effects do run there).
 */
export const injectIsBrowser = (): boolean => inject(PLATFORM_ID) === 'browser';

/**
 * A signal that follows the source made from `input`, for as long as the
 * injection context lives: `fallback` while `input` is `null` or `undefined`
 * (and on the server), the source's snapshot otherwise.
 *
 * The value is computed from the source, so it is right as soon as `input`
 * changes; an effect subscribes to the source and marks the value as
 * changed. When `input` changes, the previous source is unsubscribed and a
 * new one is made.
 */
export function injectSource<I, T>(
  input: MaybeSignal<I | null | undefined>,
  toSource: (input: I) => Source<T>,
  fallback: T
): Signal<T> {
  if (!injectIsBrowser()) return signal(fallback).asReadonly();
  const source = computed(() => {
    const current = read(input);
    return current === null || current === undefined ? null : toSource(current);
  });
  const changes = signal(0);
  const changed = (): void => changes.update((count) => count + 1);
  effect((onCleanup) => {
    const current = source();
    if (current === null) return;
    untracked(() => {
      onCleanup(current.subscribe(changed));
      // Whatever changed between the first read and this subscription.
      changed();
    });
  });
  return computed(() => {
    changes();
    const current = source();
    return current === null ? fallback : current.get();
  });
}
