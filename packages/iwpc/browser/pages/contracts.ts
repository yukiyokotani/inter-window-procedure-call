import * as v from 'valibot';

import { defineContract } from '../../src/v1';

export const parentApi = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  }
});

export const childApi = defineContract({
  echo: { params: v.object({ s: v.string() }), result: v.string() },
  /** Never settles; counts how often its signal aborted. */
  hang: { result: v.number() },
  /** A random id per page load. */
  load: { result: v.string() }
});
