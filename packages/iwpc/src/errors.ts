import type { ValidationIssue } from './contract';
import type { JsonRpcErrorObject } from './wire';

/**
 * Every error iwpc v1 produces extends `IwpcError`. Errors that come from the
 * other window are rebuilt here from JSON-RPC error objects (see
 * {@link errorFromResponse}); the class tells what happened, never the remote
 * stack.
 */
export class IwpcError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
  }
  // Spelled out per class: bundlers may rename classes.
  override name = 'IwpcError';
}

/** The call's timeout elapsed before a response arrived. */
export class IwpcTimeoutError extends IwpcError {
  override name = 'IwpcTimeoutError';
  constructor(
    readonly method: string,
    readonly timeout: number
  ) {
    super(`Call '${method}' timed out after ${timeout} ms`);
  }
}

/** The call's `signal` aborted. The remote handler was sent `$/cancel`. */
export class IwpcAbortError extends IwpcError {
  override name = 'IwpcAbortError';
  constructor(
    readonly method: string,
    reason?: unknown
  ) {
    super(`Call '${method}' was aborted`, { cause: reason });
  }
}

/** The peer (or the whole `createIwpc` instance) was closed. */
export class IwpcDisposedError extends IwpcError {
  override name = 'IwpcDisposedError';
  constructor(message = 'The peer is closed') {
    super(message);
  }
}

/**
 * The session the call belonged to ended before it was answered: the other
 * window reloaded, closed, said `$/bye`, stopped answering the heartbeat, or
 * the peer was not connected when the call was made (R5).
 */
export class IwpcConnectionLostError extends IwpcError {
  override name = 'IwpcConnectionLostError';
  constructor(message = 'The connection to the other window was lost') {
    super(message);
  }
}

/** The connection could not be established (R4, child timeout, window closed). */
export class IwpcHandshakeError extends IwpcError {
  override name = 'IwpcHandshakeError';
}

/** `-32601`: the other window has no handler for the method. */
export class IwpcMethodNotFoundError extends IwpcError {
  override name = 'IwpcMethodNotFoundError';
  constructor(
    readonly method: string,
    message = `Method '${method}' not found`
  ) {
    super(message);
  }
}

/** `-32602`: the other window rejected the params; `issues` say why. */
export class IwpcInvalidParamsError extends IwpcError {
  override name = 'IwpcInvalidParamsError';
  constructor(
    readonly method: string,
    readonly issues: readonly ValidationIssue[]
  ) {
    super(`Invalid params for '${method}': ${summarize(issues)}`);
  }
}

/** The result did not match the contract's `result` schema (checked by the caller). */
export class IwpcInvalidResultError extends IwpcError {
  override name = 'IwpcInvalidResultError';
  constructor(
    readonly method: string,
    readonly issues: readonly ValidationIssue[]
  ) {
    super(`Invalid result from '${method}': ${summarize(issues)}`);
  }
}

/**
 * The remote handler failed (`-32000`, `remoteName` = the thrown error's
 * name), or the other window answered with another error code.
 */
export class IwpcRemoteError extends IwpcError {
  override name = 'IwpcRemoteError';
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
    readonly remoteName?: string
  ) {
    super(message);
  }
}

/**
 * Something on the wire that was not acted on: an invalid or unexpected
 * message, a notification whose params failed validation, a notification
 * that could not be sent. Reported through `onProtocolError`; a call rejects
 * with it only when the other window answers `-32700` / `-32600`.
 */
export class IwpcProtocolError extends IwpcError {
  override name = 'IwpcProtocolError';
  constructor(
    readonly reason: string,
    message: string,
    readonly detail?: unknown,
    options?: { cause?: unknown }
  ) {
    super(message, options);
  }
}

/** A transport could not send (it is closed, or the payload cannot be cloned). */
export class IwpcTransportError extends IwpcError {
  override name = 'IwpcTransportError';
}

function summarize(issues: readonly ValidationIssue[]): string {
  const first = issues[0];
  if (first === undefined) return 'no issues reported';
  const where =
    first.path !== undefined && first.path.length > 0
      ? ` at ${first.path.join('.')}`
      : '';
  const more = issues.length > 1 ? ` (+${issues.length - 1} more)` : '';
  return `${first.message}${where}${more}`;
}

// ---------------------------------------------------------------------------
// Cross-window errors

/** Reads `key` of an untrusted value; `undefined` if anything throws. */
function read(value: unknown, key: string): unknown {
  try {
    if (typeof value !== 'object' || value === null) return undefined;
    return (value as Record<string, unknown>)[key];
  } catch {
    return undefined;
  }
}

/**
 * Validation issues as the other window sent them (`error.data.issues`),
 * reduced to plain `{ message, path? }`. Anything else is dropped.
 */
export function issuesFrom(data: unknown): ValidationIssue[] {
  const raw = read(data, 'issues');
  if (!Array.isArray(raw)) return [];
  const issues: ValidationIssue[] = [];
  for (const item of raw.slice(0, 100) as unknown[]) {
    const message = read(item, 'message');
    const path = read(item, 'path');
    const issue: ValidationIssue = {
      message: typeof message === 'string' ? message : 'Invalid value'
    };
    if (Array.isArray(path)) {
      const keys = (path as unknown[]).filter(
        (k): k is string | number =>
          typeof k === 'string' || typeof k === 'number'
      );
      if (keys.length > 0) issue.path = keys;
    }
    issues.push(issue);
  }
  return issues;
}

export type ResponseErrorKind =
  | 'methodNotFound'
  | 'invalidParams'
  | 'remote'
  | 'protocol';

/**
 * The design's error table: a JSON-RPC error object received for a call to
 * `method`, as the error the caller's promise rejects with.
 */
export function errorFromResponse(
  method: string,
  kind: ResponseErrorKind,
  error: JsonRpcErrorObject | undefined
): IwpcError {
  const code = error?.code ?? -32603;
  const message =
    typeof error?.message === 'string' ? error.message : 'Unknown error';
  switch (kind) {
    case 'methodNotFound':
      return new IwpcMethodNotFoundError(method);
    case 'invalidParams':
      return new IwpcInvalidParamsError(method, issuesFrom(error?.data));
    case 'protocol':
      return new IwpcProtocolError(
        'remoteRejected',
        `The other window rejected the call to '${method}' as invalid (${code}): ${message}`,
        error
      );
    case 'remote': {
      const name = read(error?.data, 'name');
      return new IwpcRemoteError(
        method,
        code,
        message,
        error?.data,
        typeof name === 'string' ? name : undefined
      );
    }
  }
}
