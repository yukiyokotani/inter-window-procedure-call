import type { Transport } from '../transport';
import type { JsonRpcId, JsonRpcMessage } from '../wire';

/**
 * A session transport offered to the child together with a `$/connect`
 * result. The peer calls `open()` only if `step` opens it in the step that
 * processes that result; otherwise it forgets the offer _without closing
 * anything_ (shell obligation 5: closing it would close the parent's current
 * session, which the model does not do).
 */
export interface SessionOffer {
  open(): Transport;
}

/**
 * One handshake path, as the peer shell sees it. Each `connect/` adapter
 * (window, broadcast, custom transport) turns window or channel events into
 * calls of the `deliver` function and executes the core's handshake effects
 * (`sendHandshake`, parent `openTransport`) through `post` and
 * `createSession`. Adapters never interpret messages: they filter by source
 * and origin, then hand raw data to the peer, which parses it.
 */
export interface Handshake {
  /** Start listening. `deliver` gets the raw data of every message on the path. */
  start(deliver: (data: unknown, offer?: SessionOffer) => void): void;
  /**
   * Post on the handshake path. On the parent, `session` is the transport
   * `createSession` just made for this `$/connect` result (its other end
   * travels with the result).
   */
  post(message: JsonRpcMessage, session?: Transport): void;
  /** Parent only: a new session transport for `$/connect` id `connectId` (R1). */
  readonly createSession?: ((connectId: JsonRpcId) => Transport) | undefined;
  /** Stop listening; release everything not handed to the peer. Idempotent. */
  close(): void;
  /**
   * The page went into the back/forward cache: let go of whatever keeps it
   * from staying there or wakes it (an open `BroadcastChannel` does both).
   * Runs after the peer's own `suspend`, which has said its `$/bye`s.
   */
  readonly suspend?: (() => void) | undefined;
  /** The page is back: listen again. Runs before the peer's `resume`. */
  readonly resume?: (() => void) | undefined;
}
