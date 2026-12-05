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
