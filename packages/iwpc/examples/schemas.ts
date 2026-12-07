import { defineContract } from '@silurus/iwpc';
import { type } from 'arktype';
import * as v from 'valibot';
import { z } from 'zod';

// Valibot, zod and ArkType all implement Standard Schema, and may be mixed.
export const api = defineContract({
  add: {
    params: z.object({ a: z.number(), b: z.number() }),
    result: z.number()
  },
  rename: {
    params: v.object({
      id: v.string(),
      name: v.pipe(v.string(), v.minLength(1))
    }),
    result: v.boolean()
  },
  tag: {
    params: type({ label: 'string' }),
    result: type('string[]')
  },
  // Procedures without `params` take no argument.
  reset: {}
});
