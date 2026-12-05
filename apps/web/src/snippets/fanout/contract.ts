import { defineContract } from '@silurus/iwpc';

export const parentApi = defineContract({});

export const childApi = defineContract({
  increment: {}
});
