import * as solid from 'solid-js';
import type { Accessor } from 'solid-js';

import type { Source } from '../binding';

/** A value, or an accessor of it. */
export type MaybeAccessor<T> = T | Accessor<T>;

/** Reads a `MaybeAccessor`. None of the values these primitives take is a function. */
export const read = <T>(input: MaybeAccessor<T>): T =>
  typeof input === 'function' ? (input as Accessor<T>)() : input;

/**
 * Solid 2 has `flush`; Solid 1 does not. Asked with `in`, so a bundler does
 * not report a missing export when it is built against Solid 1.
 */
const SOLID_2 = 'flush' in solid;

type Cleanup = (() => void) | void;

/**
 * An effect in both majors: `compute` is tracked, `apply` runs untracked
 * with its result, after mount and after every change, and the cleanup it
 * returns runs before the next `apply` and when the owner is disposed.
 * Neither runs `apply` on the server.
 *
 * Solid 2's `createEffect` takes the two functions; Solid 1's takes one,
 * which is built here.
 */
export function watch<T>(compute: () => T, apply: (value: T) => Cleanup): void {
  if (SOLID_2) {
    solid.createEffect(compute, apply);
    return;
  }
  (solid.createEffect as unknown as (fn: () => void) => void)(() => {
    const value = compute();
    const cleanup = solid.untrack(() => apply(value));
    if (cleanup !== undefined) solid.onCleanup(cleanup);
  });
}

/**
 * A signal that only code outside a computation writes (an `apply`, or a
 * callback of the library). The setter takes the value itself, never an
 * updater function.
 */
export function createValue<T>(initial: T): [Accessor<T>, (value: T) => void] {
  // Both majors: `createSignal(value)` and a setter that accepts an updater.
  // (Solid 2 also types a function argument as a computation; the values
  // held here are never functions.)
  const createSignal = solid.createSignal as unknown as (
    value: T
  ) => [Accessor<T>, (update: () => T) => unknown];
  const [value, setValue] = createSignal(initial);
  return [value, (next) => void setValue(() => next)];
}

/**
 * An accessor that follows the source made from `input`, for as long as the
 * owner lives: `fallback` while `input` is `null` or `undefined` (and on
 * the server), the source's snapshot otherwise. When `input` changes, the
 * previous source is unsubscribed and a new one is made.
 */
export function fromSource<I, T>(
  input: MaybeAccessor<I | null | undefined>,
  toSource: (input: I) => Source<T>,
  fallback: T
): Accessor<T> {
  const [value, setValue] = createValue(fallback);
  watch(
    () => read(input),
    (current) => {
      if (current === null || current === undefined) {
        setValue(fallback);
        return;
      }
      const source = toSource(current);
      const off = source.subscribe(() => setValue(source.get()));
      setValue(source.get());
      return off;
    }
  );
  return value;
}
