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

export class IwpcTransportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'IwpcTransportError';
  }
}
