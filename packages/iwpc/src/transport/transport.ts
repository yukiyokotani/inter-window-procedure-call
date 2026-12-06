/**
 * What a peer sends over: a `MessagePort`, a `BroadcastChannel`, or your own
 * (a WebSocket, a worker). Messages are JSON-RPC objects whose payloads are
 * the values your contract's schemas accept. A transport that encodes with
 * JSON carries them as long as those values are JSON values: iwpc itself
 * sends no `undefined` (a handler that returns nothing answers `null`, and a
 * `void` result schema reads it back as `undefined`), but a `Date`, a `Map`
 * or an `undefined` inside your own params or results changes shape on the
 * way. Use a structured-clone transport, or schemas that take JSON values.
 */
export interface Transport {
  /** Throws `IwpcTransportError` when the transport is closed or the message cannot be sent. */
  send(message: unknown, transfer?: Transferable[]): void;
  onMessage(listener: (data: unknown) => void): () => void;
  /** Fires at most once. A listener added after close fires asynchronously, once. */
  onClose(listener: () => void): () => void;
  /** Idempotent. */
  close(): void;
  readonly closed: boolean;
}

// The error class lives with the others in `errors.ts`; re-exported here so
// that this layer's API is unchanged.
export { IwpcTransportError } from '../errors';
