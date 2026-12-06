import type { Handshake, SessionOffer } from '../connect/types';
import type { ContractDefinition, Implementation } from '../contract';
import type { IwpcProtocolError } from '../errors';
import { createPeer } from '../peer';
import type { HeartbeatOptions, PeerHandle } from '../peer';
import { createMemoryTransportPair } from '../transport';
import type { MemoryTransportPair, Transport } from '../transport';
import type { JsonRpcMessage } from '../wire';

/**
 * One real peer whose other side the test plays by hand: it sees every
 * handshake post and every message on the session transports, and sends
 * raw data back. Session transports are in-memory pairs (`ours`, `theirs`).
 */
export interface Scripted {
  readonly handle: PeerHandle<ContractDefinition>;
  readonly errors: IwpcProtocolError[];
  /** Handshake messages the peer posted. */
  readonly posts: JsonRpcMessage[];
  /** Session pairs: `[peer's end, test's end]`, in creation order. */
  readonly sessions: MemoryTransportPair[];
  /** Messages the peer sent on each session, by session index. */
  readonly sent: unknown[][];
  /** Raw data on the handshake path, optionally with a session offer. */
  handshake(data: unknown, offer?: SessionOffer): void;
  /** The test's end of the last session. */
  readonly remote: Transport;
  /** Messages the peer sent on the last session. */
  readonly last: unknown[];
}

export interface ScriptedOptions {
  readonly role: 'parent' | 'child';
  readonly remote?: ContractDefinition | undefined;
  readonly serve?: Implementation<ContractDefinition> | undefined;
  readonly timeout?: number | undefined;
  readonly handshakeTimeout?: number | undefined;
  readonly heartbeat?: HeartbeatOptions | undefined;
  readonly maxAttempts?: number | undefined;
  readonly maxConcurrentHandlers?: number | undefined;
}

export function scripted(options: ScriptedOptions): Scripted {
  const posts: JsonRpcMessage[] = [];
  const sessions: MemoryTransportPair[] = [];
  const sent: unknown[][] = [];
  const errors: IwpcProtocolError[] = [];
  let deliver: ((data: unknown, offer?: SessionOffer) => void) | undefined;

  const newSession = (): MemoryTransportPair => {
    const pair = createMemoryTransportPair();
    const log: unknown[] = [];
    sessions.push(pair);
    sent.push(log);
    pair[1].onMessage((data) => log.push(data));
    return pair;
  };

  const handshake: Handshake = {
    start(d) {
      deliver = d;
    },
    createSession:
      options.role === 'parent' ? () => newSession()[0] : undefined,
    post(message) {
      posts.push(message);
    },
    close() {
      deliver = undefined;
    }
  };

  const handle = createPeer({
    role: options.role,
    remote: options.remote ?? {},
    serve: options.serve,
    handshake,
    timeout: options.timeout ?? 1_000,
    handshakeTimeout: options.handshakeTimeout ?? 5_000,
    connectRetryInterval: 100,
    maxAttempts: options.maxAttempts,
    maxConcurrentHandlers: options.maxConcurrentHandlers,
    heartbeat: options.heartbeat,
    epoch: 'E',
    onProtocolError: (error) => errors.push(error)
  });

  return {
    handle,
    errors,
    posts,
    sessions,
    sent,
    handshake(data, offer) {
      deliver?.(data, offer);
    },
    get remote() {
      const last = sessions[sessions.length - 1];
      if (last === undefined) throw new Error('no session yet');
      return last[1];
    },
    get last() {
      return sent[sent.length - 1] ?? [];
    }
  };
}

/** `$/connect` request as a child page with `epoch` posts it. */
export function connectRequest(epoch: string, attempt = 1): JsonRpcMessage {
  return {
    jsonrpc: '2.0',
    id: `${epoch}:${attempt}`,
    method: '$/connect',
    params: { protocol: 1, epoch }
  };
}

/**
 * Plays the child taking the last session a scripted parent offered: its
 * `$/ready` (R20).
 */
export function ready(s: Scripted): void {
  s.remote.send({ jsonrpc: '2.0', method: '$/ready' });
}

/** The parent's result for `$/connect` id `id`. */
export function connectResult(id: string, epoch = 'P'): JsonRpcMessage {
  return { jsonrpc: '2.0', id, result: { protocol: 1, epoch } };
}

/**
 * Connects a scripted child: answers its first `$/connect` post with a new
 * session whose test end is returned.
 */
export function acceptChild(s: Scripted): MemoryTransportPair {
  const post = s.posts.find((m) => 'method' in m && m.method === '$/connect');
  if (post === undefined || !('id' in post)) {
    throw new Error('the child has not posted $/connect yet');
  }
  const pair = createMemoryTransportPair();
  const log: unknown[] = [];
  s.sessions.push(pair);
  s.sent.push(log);
  pair[1].onMessage((data) => log.push(data));
  s.handshake(connectResult(String(post.id)), { open: () => pair[0] });
  return pair;
}

/** Lets queued microtasks (memory transport deliveries) run. */
export async function flush(times = 5): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}
