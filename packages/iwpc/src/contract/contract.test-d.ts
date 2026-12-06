/**
 * Type-level tests, compiled by tsc and never executed. Positive checks use
 * `satisfies`; negative ones use `@ts-expect-error`.
 */
import * as v from 'valibot';
import { z } from 'zod';

import {
  defineContract,
  implement,
  type CallApi,
  type CallArgs,
  type HandlerContext,
  type Handlers,
  type NotificationNames,
  type NotifyApi,
  type ParamsInput,
  type ParamsOutput,
  type RequestNames,
  type ResultInput,
  type ResultOutput
} from './index';

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
declare function assertType<T extends true>(): T;

const api = defineContract({
  add: {
    params: v.object({ a: v.number(), b: v.number() }),
    result: v.number()
  },
  ping: { result: v.literal('pong') },
  log: { params: v.object({ line: v.string() }) },
  tick: {},
  coerce: {
    params: z.object({ n: z.string().transform(Number) }),
    result: z.number().transform(String)
  },
  tuple: { params: z.tuple([z.string(), z.number()]), result: v.null() }
});
type Api = typeof api;

// kinds
assertType<Equal<RequestNames<Api>, 'add' | 'ping' | 'coerce' | 'tuple'>>();
assertType<Equal<NotificationNames<Api>, 'log' | 'tick'>>();

// params / result types, input vs output
assertType<Equal<ParamsInput<Api, 'add'>, { a: number; b: number }>>();
assertType<Equal<ParamsInput<Api, 'coerce'>, { n: string }>>();
assertType<Equal<ParamsOutput<Api, 'coerce'>, { n: number }>>();
assertType<Equal<ResultInput<Api, 'coerce'>, number>>();
assertType<Equal<ResultOutput<Api, 'coerce'>, string>>();
assertType<Equal<ParamsInput<Api, 'ping'>, undefined>>();
assertType<Equal<ResultOutput<Api, 'log'>, void>>();
assertType<Equal<ParamsInput<Api, 'tuple'>, [string, number]>>();

// call args
assertType<Equal<CallArgs<Api, 'add'>, [params: { a: number; b: number }]>>();
assertType<Equal<CallArgs<Api, 'ping'>, []>>();
assertType<
  Equal<
    CallArgs<Api, 'ping', { timeout?: number }>,
    [options?: { timeout?: number }]
  >
>();

declare const call: CallApi<Api, { timeout?: number }>;
declare const notify: NotifyApi<Api>;

void call.ping();
void call.ping({ timeout: 1 });
void call.add({ a: 1, b: 2 }, { timeout: 1 });
void call.coerce({ n: '1' });
void call.tuple(['a', 1]);
const sum: Promise<number> = call.add({ a: 1, b: 2 });
const text: Promise<string> = call.coerce({ n: '1' });
notify.log({ line: 'x' });
notify.tick();

// @ts-expect-error params are required
void call.add();
// @ts-expect-error wrong params
void call.add({ a: 'x', b: 2 });
// @ts-expect-error a request is not a notification
notify.add({ a: 1, b: 2 });
// @ts-expect-error a notification is not a request
void call.log({ line: 'x' });
// @ts-expect-error ping takes no params
void call.ping({ a: 1 });
// @ts-expect-error notification params required
notify.log();
void sum;
void text;

// handlers
assertType<
  Equal<
    Handlers<Api>['coerce'],
    (params: { n: number }, ctx: HandlerContext) => number | Promise<number>
  >
>();

implement(api, {
  add: ({ a, b }, { signal }) => {
    signal.throwIfAborted();
    return a + b;
  },
  ping: () => 'pong',
  log: ({ line }) => {
    void line;
  },
  tick: async () => {
    /* no-op */
  },
  coerce: async ({ n }) => n * 2,
  tuple: ([s, n]) => {
    void s;
    void n;
    return null;
  }
});

implement(api, {
  add: () => 1,
  ping: () => 'pong',
  log: () => undefined,
  tick: () => undefined,
  coerce: () => 1,
  // @ts-expect-error result input of tuple is null
  tuple: () => 1
});

// @ts-expect-error missing handlers
implement(api, { add: () => 1 });

implement(api, {
  add: () => 1,
  ping: () => 'pong',
  log: () => undefined,
  tick: () => undefined,
  coerce: () => 1,
  tuple: () => null,
  // @ts-expect-error extra handler
  extra: () => 1
});

implement(api, {
  // @ts-expect-error handler params must match the schema output
  add: ({ a }: { a: string }) => a,
  ping: () => 'pong',
  log: () => undefined,
  tick: () => undefined,
  coerce: () => 1,
  tuple: () => null
});

// defineContract compile errors
defineContract({
  // @ts-expect-error reserved prefix
  '$/cancel': { params: v.object({}) }
});
defineContract({
  // @ts-expect-error empty method name
  '': {}
});
defineContract({
  // @ts-expect-error params input must be an object or array
  a: { params: v.string() }
});
defineContract({
  // @ts-expect-error optional object input is not allowed
  a: { params: v.optional(v.object({})) }
});
defineContract({
  // @ts-expect-error params is not a Standard Schema
  a: { params: { type: 'string' } }
});
defineContract({
  // @ts-expect-error unknown key
  a: { results: v.string() }
});

// result may be any type
defineContract({
  a: { result: v.string() },
  b: { result: v.optional(v.number()) }
});
// array params
defineContract({ a: { params: v.array(v.string()) } });

// Params that are objects but not records or arrays (#82, finding 25).
defineContract({
  // @ts-expect-error a Date is not by-name params
  a: { params: v.date() }
});
defineContract({
  // @ts-expect-error a Map is not by-name params
  a: { params: v.map(v.string(), v.number()) }
});
defineContract({
  // @ts-expect-error a Set is not by-position params
  a: { params: v.set(v.string()) }
});
defineContract({
  // @ts-expect-error a typed array is not by-position params
  a: { params: v.instance(Uint8Array) }
});
// A record whose values are such objects is fine.
defineContract({ a: { params: v.object({ when: v.date() }) } });
// An interface-typed record is fine.
interface Point {
  readonly x: number;
}
defineContract({
  a: { params: v.custom<Point>((p) => typeof p === 'object') }
});
