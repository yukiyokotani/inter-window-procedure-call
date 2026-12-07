import type {
  InferInput,
  InferOutput,
  StandardSchemaV1
} from './standardSchema';

/** A procedure with `result` is a request; without it, a notification. */
export interface ProcedureDefinition {
  readonly params?: StandardSchemaV1 | undefined;
  readonly result?: StandardSchemaV1 | undefined;
}

/** What `defineContract` accepts: a plain object of procedures. */
export type ContractInput = Readonly<Record<string, ProcedureDefinition>>;

declare const definedByDefineContract: unique symbol;
/**
 * Type-level stamp that only `defineContract` puts on a procedure. Every
 * API that takes a contract asks for the stamp, so a hand-written object
 * (which skipped the checks) is a compile error, not a run-time surprise.
 */
export interface CheckedProcedure extends ProcedureDefinition {
  readonly [definedByDefineContract]: true;
}

/**
 * A contract made by `defineContract`: what `implement`, `peer`s and buses
 * accept, and the constraint to use in generic code (`<C extends
 * ContractDefinition>`).
 */
export type ContractDefinition = Readonly<Record<string, CheckedProcedure>>;

/** A validated, frozen contract: the definition it came from, stamped. */
export type Contract<D extends ContractInput = ContractInput> = {
  readonly [M in keyof D]: Readonly<D[M]> & {
    readonly [definedByDefineContract]: true;
  };
};

declare const contractError: unique symbol;
/** Shape that no real value has, so a violation reads as `…is missing '<message>'`. */
type ContractError<Message extends string> = {
  readonly [contractError]: Message;
};

type IsAny<T> = 0 extends 1 & T ? true : false;

/**
 * Names the language calls on an object without being asked: `String(x)`,
 * a template literal, `+x` and `JSON.stringify` (#82, finding 25).
 * `constructor` is only read (plain-object checks), never called, so it
 * stays allowed.
 */
type ImplicitName = 'toString' | 'valueOf' | 'toJSON';
const IMPLICIT_NAMES: ReadonlySet<string> = new Set<ImplicitName>([
  'toString',
  'valueOf',
  'toJSON'
]);

type CheckName<M> = [M] extends [string]
  ? M extends `$/${string}`
    ? ContractError<`Method name '${M}' is invalid: the '$/' prefix is reserved`>
    : M extends ''
      ? ContractError<'Method names must not be empty'>
      : M extends '__proto__'
        ? ContractError<"Method name '__proto__' is invalid: it cannot be a property of a contract">
        : M extends 'then'
          ? ContractError<"Method name 'then' is invalid: it would make 'peer.call' (and 'peer.notify') thenable">
          : M extends ImplicitName
            ? ContractError<`Method name '${M}' is invalid: JavaScript calls it without being asked (String(), templates, JSON.stringify), which would send a request`>
            : M extends `${number}`
              ? ContractError<`Method name '${M}' is invalid: names that read as numbers are not allowed`>
              : unknown
  : ContractError<'Method names must be strings (numbers and symbols are not allowed)'>;

/**
 * Objects that are not plain records or arrays: by-name params are a
 * record, by-position params an array (#82, finding 25).
 */
type NotPlain =
  | Date
  | RegExp
  | ReadonlyMap<unknown, unknown>
  | ReadonlySet<unknown>
  | WeakMap<object, unknown>
  | WeakSet<object>
  | ArrayBuffer
  | ArrayBufferView
  | Promise<unknown>
  | Error;

type ParamsProblem =
  'params must accept an object or an array (JSON-RPC by-name / by-position); omit params for procedures without input';

type CheckEntry<E> = E extends { readonly params: infer P }
  ? P extends StandardSchemaV1
    ? IsAny<InferInput<P>> extends true
      ? { readonly params: ContractError<ParamsProblem> }
      : [InferInput<P>] extends [(...args: never) => unknown]
        ? { readonly params: ContractError<ParamsProblem> }
        : [InferInput<P>] extends [NotPlain]
          ? { readonly params: ContractError<ParamsProblem> }
          : [InferInput<P>] extends [object]
            ? unknown
            : { readonly params: ContractError<ParamsProblem> }
    : unknown
  : unknown;

// String keys only: an entry taken from another contract carries the stamp.
type CheckExtraKeys<E> = [
  Exclude<keyof E & string, 'params' | 'result'>
] extends [never]
  ? unknown
  : ContractError<`Unknown procedure key '${Exclude<keyof E & string, 'params' | 'result'>}': expected only 'params' and 'result'`>;

type CheckDefinition<D> = {
  readonly [M in keyof D]: CheckName<M> &
    CheckEntry<D[M]> &
    CheckExtraKeys<D[M]>;
};

const RESERVED_PREFIX = '$/';

export function isStandardSchema(value: unknown): value is StandardSchemaV1 {
  if (typeof value !== 'object' || value === null) return false;
  const props = (value as { '~standard'?: unknown })['~standard'];
  return (
    typeof props === 'object' &&
    props !== null &&
    (props as { version?: unknown }).version === 1 &&
    typeof (props as { validate?: unknown }).validate === 'function'
  );
}

function checkSchema(method: string, key: string, schema: unknown): void {
  if (!isStandardSchema(schema)) {
    throw new TypeError(
      `Contract method '${method}': '${key}' must be a Standard Schema (an object with '~standard' of version 1 and a validate function)`
    );
  }
}

/** Method names the library cannot serve, and why (mirrors `CheckName`). */
function checkMethodName(method: string): void {
  if (method === '') {
    throw new TypeError('Contract method names must not be empty');
  }
  if (method.startsWith(RESERVED_PREFIX)) {
    throw new TypeError(
      `Contract method '${method}' is invalid: the '${RESERVED_PREFIX}' prefix is reserved`
    );
  }
  if (method === '__proto__') {
    throw new TypeError(
      "Contract method '__proto__' is invalid: it cannot be a property of a contract"
    );
  }
  if (method === 'then') {
    throw new TypeError(
      "Contract method 'then' is invalid: it would make 'peer.call' (and 'peer.notify') thenable, so awaiting one would send a request"
    );
  }
  if (IMPLICIT_NAMES.has(method)) {
    throw new TypeError(
      `Contract method '${method}' is invalid: JavaScript calls it without being asked (String(), templates, JSON.stringify), which would send a request`
    );
  }
  if (method.trim() !== '' && !Number.isNaN(Number(method))) {
    throw new TypeError(
      `Contract method '${method}' is invalid: names that read as numbers are not allowed`
    );
  }
}

/** The run-time half of `CheckDefinition`; `who` names the caller in messages. */
function assertDefinition(definition: unknown, who: string): readonly string[] {
  if (typeof definition !== 'object' || definition === null) {
    throw new TypeError(`${who} expects an object of procedures`);
  }
  const prototype: unknown = Object.getPrototypeOf(definition);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `${who} expects a plain object: a literal '__proto__' key sets the prototype instead of defining a method ('__proto__' is not a valid method name)`
    );
  }
  if (Object.getOwnPropertySymbols(definition).length > 0) {
    throw new TypeError(
      `${who}: Contract method names must be strings (symbol keys are not allowed)`
    );
  }
  const methods = Object.keys(definition);
  for (const method of methods) {
    checkMethodName(method);
    const entry: unknown = (definition as Record<string, unknown>)[method];
    if (typeof entry !== 'object' || entry === null) {
      throw new TypeError(
        `Contract method '${method}' must be an object with optional 'params' and 'result'`
      );
    }
    for (const key of Object.keys(entry)) {
      if (key !== 'params' && key !== 'result') {
        throw new TypeError(
          `Contract method '${method}' has unknown key '${key}': expected only 'params' and 'result'`
        );
      }
    }
    const { params, result } = entry as { params?: unknown; result?: unknown };
    if (params !== undefined) checkSchema(method, 'params', params);
    if (result !== undefined) checkSchema(method, 'result', result);
  }
  return methods;
}

/**
 * Validates a contract and freezes it. Method names must be strings other
 * than `''`, `'$/…'` (reserved), `'__proto__'`, `'then'` (it would make
 * `peer.call` thenable), `'toString'`, `'valueOf'`, `'toJSON'` (called
 * without being asked) and names that read as numbers; `params` schemas
 * must accept an object or an array. Violations are compile errors where
 * the types can see them and a `TypeError` here otherwise.
 */
export function defineContract<const D extends ContractInput>(
  definition: D & CheckDefinition<D>
): Contract<D> {
  const methods = assertDefinition(definition, 'defineContract');
  const entries = methods.map(
    (method) =>
      [
        method,
        Object.freeze({ ...(definition as Record<string, object>)[method] })
      ] as const
  );
  // fromEntries defines own properties; no method is named '__proto__' (rejected above).
  // The runtime checks above establish what CheckDefinition proves statically.
  return Object.freeze(Object.fromEntries(entries)) as Contract<D>;
}

export type MethodNames<C extends ContractDefinition> = keyof C & string;

/** `C[M]` is a request. */
type IsRequest<C extends ContractDefinition, M extends keyof C> = C[M] extends {
  readonly result: StandardSchemaV1;
}
  ? true
  : false;

export type RequestNames<C extends ContractDefinition> = {
  [M in MethodNames<C>]: IsRequest<C, M> extends true ? M : never;
}[MethodNames<C>];

export type NotificationNames<C extends ContractDefinition> = Exclude<
  MethodNames<C>,
  RequestNames<C>
>;

export type HasParams<
  C extends ContractDefinition,
  M extends keyof C
> = C[M] extends { readonly params: StandardSchemaV1 } ? true : false;

/** `undefined` for a procedure without `params`. */
export type ParamsInput<
  C extends ContractDefinition,
  M extends keyof C
> = C[M] extends { readonly params: infer P extends StandardSchemaV1 }
  ? InferInput<P>
  : undefined;

export type ParamsOutput<
  C extends ContractDefinition,
  M extends keyof C
> = C[M] extends { readonly params: infer P extends StandardSchemaV1 }
  ? InferOutput<P>
  : undefined;

/** `void` for a notification. */
export type ResultInput<
  C extends ContractDefinition,
  M extends keyof C
> = C[M] extends { readonly result: infer R extends StandardSchemaV1 }
  ? InferInput<R>
  : void;

export type ResultOutput<
  C extends ContractDefinition,
  M extends keyof C
> = C[M] extends { readonly result: infer R extends StandardSchemaV1 }
  ? InferOutput<R>
  : void;

/**
 * Argument list of a caller-side function: `[params]` when the procedure has
 * params, `[]` when it does not, followed by an optional `options` argument
 * when `Options` is given.
 */
export type CallArgs<
  C extends ContractDefinition,
  M extends keyof C,
  Options = never
> = [Options] extends [never]
  ? HasParams<C, M> extends true
    ? [params: ParamsInput<C, M>]
    : []
  : HasParams<C, M> extends true
    ? [params: ParamsInput<C, M>, options?: Options]
    : [options?: Options];

/** Argument list for one procedure entry (see `CallArgs`, which takes the contract and name). */
type EntryArgs<E, Options> = E extends {
  readonly params: infer P extends StandardSchemaV1;
}
  ? [Options] extends [never]
    ? [params: InferInput<P>]
    : [params: InferInput<P>, options?: Options]
  : [Options] extends [never]
    ? []
    : [options?: Options];

/**
 * The caller-side function of one entry. Written as one conditional type
 * that is distributive over `E` on purpose: for generic code (`C extends
 * typeof api`, `peer.call.add(...)`) TypeScript evaluates it with `C['add']`
 * replaced by its constraint, so the member is callable without casts.
 *
 * An entry is a request (has a `result`), a notification (no `result` key),
 * or the base entry of `ContractDefinition` (an optional `result`: the
 * contract is not known), which offers nothing.
 */
type RequestFn<E, Options, Name extends string> = E extends {
  readonly result: infer R extends StandardSchemaV1;
}
  ? (...args: EntryArgs<E, Options>) => Promise<InferOutput<R>>
  : 'result' extends keyof E
    ? unknown
    : ContractError<`'${Name}' is a notification: use notify.${Name}`>;

type NotifyFn<E, Options, Name extends string> = E extends {
  readonly result: StandardSchemaV1;
}
  ? ContractError<`'${Name}' is a request: use call.${Name}`>
  : 'result' extends keyof E
    ? unknown
    : (...args: EntryArgs<E, Options>) => void;

/**
 * Caller-side surface for requests: `(…args) => Promise<result output>`.
 *
 * Mapped over `keyof C` (not over a filtered key list) so that generic code
 * can use it: for `C extends typeof api`, `peer.call.add` resolves. A
 * notification's slot holds a type that says to use `notify` instead, so
 * calling it is an error with that hint.
 */
export type CallApi<C extends ContractDefinition, Options = never> = {
  readonly [M in keyof C]: RequestFn<C[M], Options, M & string>;
};

/** Caller-side surface for notifications: `(…args) => void`. */
export type NotifyApi<C extends ContractDefinition, Options = never> = {
  readonly [M in keyof C]: NotifyFn<C[M], Options, M & string>;
};

/**
 * The connection a request or notification arrived on, as a handler sees
 * it. Every `Peer` is one, so `ctx.peer === child` tells which window
 * called; its identity is stable across reloads of the other window.
 * (Declared here so that `contract` does not depend on the peer layer.)
 */
export interface CallerPeer {
  readonly state: 'connecting' | 'connected' | 'reconnecting' | 'closed';
  close(): void;
}

export interface HandlerContext {
  /**
   * Requests: aborts when the caller cancels (`$/cancel`) or the session
   * ends. Notifications: aborts when the session it arrived on ends.
   */
  readonly signal: AbortSignal;
  readonly peer: CallerPeer;
}

/** A handler of any contract: what `Handlers<ContractDefinition>` holds. */
// `never` params make every handler assignable (parameters are
// contravariant), without `any` (#82, finding 25).
export type AnyHandler = (params: never, ctx: HandlerContext) => unknown;

/**
 * One handler per procedure. A request's handler returns the schema's
 * input type (or a promise of it); a notification's handler may return
 * anything (it is ignored), like any `=> void` callback. For the base
 * `ContractDefinition` (no known methods) every handler takes `any`, which
 * makes every `Implementation<C>` assignable to `Implementation<ContractDefinition>`.
 */
export type Handlers<C extends ContractDefinition> = {
  readonly [M in keyof C]: string extends M
    ? AnyHandler
    : IsRequest<C, M> extends true
      ? (
          params: ParamsOutput<C, M>,
          ctx: HandlerContext
        ) => ResultInput<C, M> | Promise<ResultInput<C, M>>
      : (params: ParamsOutput<C, M>, ctx: HandlerContext) => unknown;
};

export interface Implementation<C extends ContractDefinition> {
  readonly contract: C;
  readonly handlers: Handlers<C>;
}

/** Turns an extra key of `H` into an error that names it. */
type NoExtraHandlers<C extends ContractDefinition, H> = {
  readonly [K in keyof H]?: K extends keyof C
    ? unknown
    : ContractError<`Handler '${K & string}' is not in the contract`>;
};

/**
 * Pairs a contract with its handlers: exactly one per procedure (a missing
 * or an extra handler is a compile error, also for a handlers object that
 * is not a fresh literal), checked against the contract again at run time.
 */
export function implement<
  const C extends ContractDefinition,
  const H extends Handlers<C>
>(contract: C, handlers: H & NoExtraHandlers<C, H>): Implementation<C> {
  const methods = assertDefinition(contract, 'implement');
  const provided = new Set(Object.keys(handlers));
  for (const method of methods) {
    if (typeof (handlers as Record<string, unknown>)[method] !== 'function') {
      throw new TypeError(`Missing handler for contract method '${method}'`);
    }
    provided.delete(method);
  }
  for (const extra of provided) {
    throw new TypeError(`Handler '${extra}' is not in the contract`);
  }
  return Object.freeze({ contract, handlers });
}
