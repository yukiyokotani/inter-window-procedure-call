export type JsonRpcId = string | number;
export type JsonRpcParams =
  | readonly unknown[]
  | { readonly [key: string]: unknown };

export type JsonRpcErrorObject = {
  code: number;
  message: string;
  data?: unknown;
};

export type JsonRpcRequest = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  method: string;
  params?: JsonRpcParams;
};
export type JsonRpcNotification = {
  jsonrpc: '2.0';
  method: string;
  params?: JsonRpcParams;
};
export type JsonRpcSuccess = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
};
export type JsonRpcFailure = {
  jsonrpc: '2.0';
  id: JsonRpcId | null;
  error: JsonRpcErrorObject;
};
export type JsonRpcMessage =
  | JsonRpcRequest
  | JsonRpcNotification
  | JsonRpcSuccess
  | JsonRpcFailure;

export const ErrorCode = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  HandlerError: -32000,
  Cancelled: -32001
} as const;

export const ReservedMethod = {
  Connect: '$/connect',
  Cancel: '$/cancel',
  Ping: '$/ping',
  Bye: '$/bye',
  /** A window-tree message (`src/core/tree`), as a notification. */
  Tree: '$/tree'
} as const;

export type ReservedMethodName =
  (typeof ReservedMethod)[keyof typeof ReservedMethod];

const RESERVED_PREFIX = '$/';

export function isReservedMethod(method: string): boolean {
  return method.startsWith(RESERVED_PREFIX);
}

export function request(
  id: JsonRpcId,
  method: string,
  params?: JsonRpcParams
): JsonRpcRequest {
  return params === undefined
    ? { jsonrpc: '2.0', id, method }
    : { jsonrpc: '2.0', id, method, params };
}

export function notification(
  method: string,
  params?: JsonRpcParams
): JsonRpcNotification {
  return params === undefined
    ? { jsonrpc: '2.0', method }
    : { jsonrpc: '2.0', method, params };
}

export function success(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

export function failure(
  id: JsonRpcId | null,
  code: number,
  message: string,
  data?: unknown
): JsonRpcFailure {
  const error: JsonRpcErrorObject =
    data === undefined ? { code, message } : { code, message, data };
  return { jsonrpc: '2.0', id, error };
}

export type ParsedMessage =
  | ({ kind: 'request' } & JsonRpcRequest)
  | ({ kind: 'notification' } & JsonRpcNotification)
  | ({ kind: 'success' } & JsonRpcSuccess)
  | ({ kind: 'failure' } & JsonRpcFailure);

export type ParseFailure = {
  code: typeof ErrorCode.InvalidRequest;
  /** The request id when it could be read safely, else `null`. */
  id: JsonRpcId | null;
  message: string;
  /**
   * The message had a `method` (any value but `undefined`): it was meant as a
   * request or notification. Only these are answered with `-32600`; an
   * invalid response-shaped message is never answered (two peers would
   * otherwise answer each other's errors forever).
   */
  request: boolean;
};

export type ParseResult =
  | { ok: true; message: ParsedMessage }
  | { ok: false; error: ParseFailure };

class Invalid extends Error {}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Any string, or any finite number (fractional ids are accepted and echoed back unchanged). */
function isId(value: unknown): value is JsonRpcId {
  return (
    typeof value === 'string' ||
    (typeof value === 'number' && Number.isFinite(value))
  );
}

function has(source: Record<string, unknown>, key: string): boolean {
  return key in source;
}

function readParams(raw: unknown): JsonRpcParams | undefined {
  if (raw === undefined) return undefined;
  if (!isObject(raw)) throw new Invalid('params must be an array or object');
  return raw;
}

function readError(raw: unknown): JsonRpcErrorObject {
  if (!isObject(raw) || Array.isArray(raw)) {
    throw new Invalid('error must be an object');
  }
  const code = raw['code'];
  const message = raw['message'];
  const data = raw['data'];
  if (typeof code !== 'number' || !Number.isInteger(code)) {
    throw new Invalid('error.code must be an integer');
  }
  if (typeof message !== 'string') {
    throw new Invalid('error.message must be a string');
  }
  return data === undefined ? { code, message } : { code, message, data };
}

function invalid(
  id: JsonRpcId | null,
  message: string,
  request = false
): ParseResult {
  return {
    ok: false,
    error: { code: ErrorCode.InvalidRequest, id, message, request }
  };
}

/**
 * Total: never throws. Each property of `data` is read at most once and the
 * returned message is a fresh object, so the untrusted input is never touched
 * again. `params`, `result` and `error.data` are passed through by reference.
 *
 * Rules: a message with `method` is a request when `id` is present (a string
 * or finite number; `null` is rejected) and a notification otherwise. A
 * message without `method` is a response when it has exactly one of `result`
 * and `error`; a failure's `id` must be present (string, finite number or
 * `null`). `undefined` counts as absent, except for `result`, where presence
 * is tested with `in`. Unknown keys are ignored.
 */
export function parseMessage(data: unknown): ParseResult {
  let id: JsonRpcId | null = null;
  let hasMethod = false;
  try {
    if (!isObject(data)) return invalid(null, 'message must be an object');
    if (Array.isArray(data)) return invalid(null, 'batches are not supported');

    const rawId = data['id'];
    if (isId(rawId)) id = rawId;
    const jsonrpc = data['jsonrpc'];
    const method = data['method'];
    hasMethod = method !== undefined;
    const params = data['params'];
    const result = data['result'];
    const error = data['error'];

    if (jsonrpc !== '2.0') throw new Invalid('jsonrpc must be "2.0"');

    if (method !== undefined) {
      if (typeof method !== 'string')
        throw new Invalid('method must be a string');
      if (has(data, 'result') || error !== undefined) {
        throw new Invalid('a method call cannot carry a result or error');
      }
      const parsedParams = readParams(params);
      const base =
        parsedParams === undefined
          ? { method }
          : { method, params: parsedParams };
      if (rawId === undefined) {
        return {
          ok: true,
          message: { kind: 'notification', jsonrpc: '2.0', ...base }
        };
      }
      if (!isId(rawId))
        throw new Invalid('id must be a string or finite number');
      return {
        ok: true,
        message: { kind: 'request', jsonrpc: '2.0', id: rawId, ...base }
      };
    }

    const hasResult = result !== undefined || has(data, 'result');
    const hasError = error !== undefined;
    if (hasResult === hasError) {
      throw new Invalid('a response needs exactly one of result and error');
    }
    if (hasResult) {
      if (!isId(rawId))
        throw new Invalid('id must be a string or finite number');
      return {
        ok: true,
        message: { kind: 'success', jsonrpc: '2.0', id: rawId, result }
      };
    }
    if (rawId !== null && !isId(rawId)) {
      throw new Invalid('id must be a string, finite number or null');
    }
    return {
      ok: true,
      message: {
        kind: 'failure',
        jsonrpc: '2.0',
        id: rawId,
        error: readError(error)
      }
    };
  } catch (e) {
    return invalid(
      id,
      e instanceof Invalid ? e.message : 'unreadable message',
      hasMethod
    );
  }
}

/**
 * A random page-load nonce. `crypto.randomUUID` exists only in secure
 * contexts; `crypto.getRandomValues` exists everywhere, so a plain-http
 * page (a LAN address, an intranet host) gets 128 random bits in hex
 * instead (#42). The epoch only has to be unique and hard to guess.
 */
export function createEpoch(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function createIdGenerator(epoch: string): () => string {
  let counter = 0;
  return () => `${epoch}:${counter++}`;
}
