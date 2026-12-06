import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

// What the parent offers the child.
export const parentApi = defineContract({
  // No `result`: a notification, fire and forget.
  increment: {}
});

// What the child offers the parent. The receiver validates `params`.
export const childApi = defineContract({
  increment: {},
  add: {
    params: v.object({ by: v.pipe(v.number(), v.integer(), v.minValue(1)) }),
    result: v.number() // the child's new count
  }
});
