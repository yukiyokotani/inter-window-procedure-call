import * as v from 'valibot';

import { defineContract } from '../../src';

/** What a lab child serves. `unknown` params/result: payload tests choose the value. */
export const labChildApi = defineContract({
  echo: { params: v.object({ v: v.unknown() }), result: v.unknown() },
  sleep: { params: v.object({ ms: v.number() }), result: v.number() },
  /** Resolves with this page load's identity. */
  whoami: {
    result: v.object({ name: v.string(), loadId: v.string(), runs: v.number() })
  },
  /** Never settles. */
  hang: { result: v.number() },
  /** Returns a function: a result that cannot be structured-cloned. */
  bad: { result: v.unknown() }
});

/** What a lab parent serves. */
export const labParentApi = defineContract({
  hello: { params: v.object({ from: v.string() }), result: v.string() },
  /** Resolves with `ms` after `ms`. */
  slow: { params: v.object({ ms: v.number() }), result: v.number() },
  /** Notification: the child tells the parent something happened. */
  note: { params: v.object({ from: v.string() }) }
});

/** A bus contract shared by the lab pages. */
export const labBusApi = defineContract({
  said: { params: v.object({ from: v.string(), text: v.string() }) }
});
