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

export type ContractDefinition = Readonly<Record<string, ProcedureDefinition>>;

/** A validated, frozen contract. Structurally the definition it came from. */
export type Contract<D extends ContractDefinition = ContractDefinition> = {
  readonly [M in keyof D]: Readonly<D[M]>;
};

declare const contractError: unique symbol;
/** Shape that no real value has, so a violation reads as `…is missing '<message>'`. */
type ContractError<Message extends string> = {
  readonly [contractError]: Message;
};

type CheckName<M> = M extends `$/${string}`
  ? ContractError<`Method name '${M}' is invalid: the '$/' prefix is reserved`>
  : M extends ''
    ? ContractError<'Method names must not be empty'>
    : unknown;

type CheckEntry<E> = E extends { readonly params: infer P }
  ? P extends StandardSchemaV1
    ? [InferInput<P>] extends [object]
      ? unknown
      : {
          readonly params: ContractError<'params must accept an object or an array (JSON-RPC by-name / by-position); omit params for procedures without input'>;
        }
    : unknown
  : unknown;

type CheckExtraKeys<E> = [Exclude<keyof E, 'params' | 'result'>] extends [never]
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

export function defineContract<const D extends ContractDefinition>(
  definition: D & CheckDefinition<D>
): Contract<D> {
  if (typeof definition !== 'object' || definition === null) {
    throw new TypeError('defineContract expects an object of procedures');
  }
  const entries = Object.keys(definition).map((method) => {
    if (method === '') {
      throw new TypeError('Contract method names must not be empty');
    }
    if (method.startsWith(RESERVED_PREFIX)) {
      throw new TypeError(
        `Contract method '${method}' is invalid: the '${RESERVED_PREFIX}' prefix is reserved`
      );
    }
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
    return [method, Object.freeze({ ...entry })] as const;
  });
  // fromEntries defines own properties, so a method named '__proto__' stays data.
  // The runtime checks above establish what CheckDefinition proves statically.
  return Object.freeze(Object.fromEntries(entries)) as Contract<D>;
}

export type MethodNames<C extends ContractDefinition> = keyof C & string;

export type RequestNames<C extends ContractDefinition> = {
  [M in MethodNames<C>]: C[M] extends { readonly result: StandardSchemaV1 }
    ? M
    : never;
}[MethodNames<C>];

export type NotificationNames<C extends ContractDefinition> = Exclude<
  MethodNames<C>,
  RequestNames<C>
>;

export type HasParams<
  C extends ContractDefinition,
  M extends MethodNames<C>
> = C[M] extends { readonly params: StandardSchemaV1 } ? true : false;

/** `undefined` for a procedure without `params`. */
export type ParamsInput<
  C extends ContractDefinition,
  M extends MethodNames<C>
> = C[M] extends { readonly params: infer P extends StandardSchemaV1 }
  ? InferInput<P>
  : undefined;

export type ParamsOutput<
  C extends ContractDefinition,
  M extends MethodNames<C>
> = C[M] extends { readonly params: infer P extends StandardSchemaV1 }
  ? InferOutput<P>
  : undefined;

/** `void` for a notification. */
export type ResultInput<
  C extends ContractDefinition,
  M extends MethodNames<C>
> = C[M] extends { readonly result: infer R extends StandardSchemaV1 }
  ? InferInput<R>
  : void;

export type ResultOutput<
  C extends ContractDefinition,
  M extends MethodNames<C>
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
  M extends MethodNames<C>,
  Options = never
> = [Options] extends [never]
  ? HasParams<C, M> extends true
    ? [params: ParamsInput<C, M>]
    : []
  : HasParams<C, M> extends true
    ? [params: ParamsInput<C, M>, options?: Options]
    : [options?: Options];

/** Caller-side surface for requests: `(…args) => Promise<result output>`. */
export type CallApi<C extends ContractDefinition, Options = never> = {
  readonly [M in RequestNames<C>]: (
    ...args: CallArgs<C, M, Options>
  ) => Promise<ResultOutput<C, M>>;
};

/** Caller-side surface for notifications: `(…args) => void`. */
export type NotifyApi<C extends ContractDefinition, Options = never> = {
  readonly [M in NotificationNames<C>]: (
    ...args: CallArgs<C, M, Options>
  ) => void;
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

export type Handlers<C extends ContractDefinition> = {
  readonly [M in MethodNames<C>]: M extends RequestNames<C>
    ? (
        params: ParamsOutput<C, M>,
        ctx: HandlerContext
      ) => ResultInput<C, M> | Promise<ResultInput<C, M>>
    : (params: ParamsOutput<C, M>, ctx: HandlerContext) => void | Promise<void>;
};

export interface Implementation<C extends ContractDefinition> {
  readonly contract: C;
  readonly handlers: Handlers<C>;
}

export function implement<const C extends ContractDefinition>(
  contract: C,
  handlers: Handlers<C>
): Implementation<C> {
  const methods = Object.keys(contract);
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
