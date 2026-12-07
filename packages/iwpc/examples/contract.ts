import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

// What the child offers the parent. Any Standard Schema library works.
export const childApi = defineContract({
  greet: {
    params: v.object({ name: v.string() }),
    result: v.string()
  }
});

// What the parent offers the child. No `result`: a notification.
export const parentApi = defineContract({
  log: { params: v.object({ line: v.string() }) }
});
