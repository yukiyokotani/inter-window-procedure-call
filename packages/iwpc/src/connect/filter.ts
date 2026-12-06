/**
 * Whether a message on a shared path (a window's `message` events, a
 * handshake channel) is meant for iwpc at all: an object whose `jsonrpc` is
 * `'2.0'`. Other traffic between the same windows is not iwpc's business and
 * is ignored without a protocol error; anything that passes is parsed by
 * the peer, which reports what is invalid. Never throws.
 */
export function looksLikeJsonRpc(data: unknown): boolean {
  try {
    return (
      typeof data === 'object' &&
      data !== null &&
      (data as { jsonrpc?: unknown }).jsonrpc === '2.0'
    );
  } catch {
    return false;
  }
}
