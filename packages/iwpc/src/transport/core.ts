import { IwpcTransportError, type Transport } from './transport';

/**
 * Listener bookkeeping shared by every transport so that the semantics are
 * identical: a throwing listener is isolated, unsubscribe is idempotent,
 * nothing is delivered after `finish()`, `onClose` fires once.
 */
export class TransportCore {
  #closed = false;
  readonly #messageListeners = new Set<(data: unknown) => void>();
  readonly #closeListeners = new Set<() => void>();

  get closed(): boolean {
    return this.#closed;
  }

  assertOpen(): void {
    if (this.#closed) throw new IwpcTransportError('Transport is closed');
  }

  onMessage(listener: (data: unknown) => void): () => void {
    // Wrapped so that adding the same function twice yields two subscriptions.
    const entry = (data: unknown): void => listener(data);
    if (!this.#closed) this.#messageListeners.add(entry);
    return () => {
      this.#messageListeners.delete(entry);
    };
  }

  onClose(listener: () => void): () => void {
    if (this.#closed) {
      let active = true;
      queueMicrotask(() => {
        if (active) swallow(listener);
      });
      return () => {
        active = false;
      };
    }
    const entry = (): void => listener();
    this.#closeListeners.add(entry);
    return () => {
      this.#closeListeners.delete(entry);
    };
  }

  emitMessage(data: unknown): void {
    if (this.#closed) return;
    for (const listener of [...this.#messageListeners]) {
      if (this.#closed) return;
      swallow(() => listener(data));
    }
  }

  /** Marks the transport closed (synchronously) and fires `onClose` listeners once. */
  finish(): boolean {
    if (this.#closed) return false;
    this.#closed = true;
    this.#messageListeners.clear();
    const listeners = [...this.#closeListeners];
    this.#closeListeners.clear();
    for (const listener of listeners) swallow(listener);
    return true;
  }
}

function swallow(fn: () => void): void {
  try {
    fn();
  } catch {
    // A faulty listener must not affect other listeners or the transport.
  }
}

export function toTransportError(
  error: unknown,
  action: string
): IwpcTransportError {
  if (error instanceof IwpcTransportError) return error;
  const detail = error instanceof Error ? `: ${error.message}` : '';
  return new IwpcTransportError(`Failed to ${action}${detail}`, {
    cause: error
  });
}

export type { Transport };
