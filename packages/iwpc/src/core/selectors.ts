import type { PeerState, PeerStatus, TimerId, TransportId } from './types';

/** The observable connection state. */
export function status(state: PeerState): PeerStatus {
  return state.conn.status;
}

/** Outbound calls waiting for a response. */
export function pendingCallCount(state: PeerState): number {
  return state.conn.status === 'connected'
    ? state.conn.session.pending.length
    : 0;
}

/** Inbound requests whose handler is still tracked. */
export function runningHandlerCount(state: PeerState): number {
  return state.conn.status === 'connected'
    ? state.conn.session.handlers.length
    : 0;
}

/** The session transport, while connected. */
export function currentTransport(state: PeerState): TransportId | null {
  return state.conn.status === 'connected'
    ? state.conn.session.transport
    : null;
}

/**
 * The timers that are armed in `state` when the shell has executed every
 * effect so far. This is the model's timer abstraction made concrete: a
 * timer is armed exactly while the action it fires is enabled.
 */
export function armedTimers(state: PeerState): readonly TimerId[] {
  const conn = state.conn;
  switch (conn.status) {
    case 'connecting':
    case 'reconnecting':
      if (state.role === 'child') {
        return state.suspended
          ? []
          : [{ kind: 'handshake' }, { kind: 'connectRetry' }];
      }
      return conn.status === 'connecting' ? [{ kind: 'handshake' }] : [];
    case 'connected': {
      const timers: TimerId[] = conn.session.pending.map((call) => ({
        kind: 'call' as const,
        ref: call.ref
      }));
      if (state.heartbeat !== null) {
        timers.push({ kind: 'heartbeat' }, { kind: 'heartbeatTimeout' });
      }
      return timers;
    }
    case 'closed':
      return [];
    default:
      exhaustive(conn);
      return [];
  }
}

/** A stable string key for a timer, for the shell's timer table. */
export function timerKey(timer: TimerId): string {
  return timer.kind === 'call' ? `call:${timer.ref}` : timer.kind;
}

/**
 * Compile-time exhaustiveness check. At run time it does nothing: `step` is
 * total, so a value the types rule out is treated as a no-op, never thrown.
 */
export function exhaustive(value: never): void {
  void value;
}
