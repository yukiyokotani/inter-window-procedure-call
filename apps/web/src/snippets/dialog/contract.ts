import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

// The popup is a dialog the parent awaits. The parent offers nothing.
export const parentApi = defineContract({});

export const dialogApi = defineContract({
  pickColor: { result: v.nullable(v.pipe(v.string(), v.hexColor())) },
  confirm: {
    params: v.object({ message: v.string() }),
    result: v.boolean()
  },
  enterText: {
    params: v.object({ prompt: v.string() }),
    result: v.nullable(v.string())
  }
});
