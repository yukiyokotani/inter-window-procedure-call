import type { Handshake, SessionOffer } from '../connect/types';
import type { ContractDefinition, Implementation } from '../contract';
import type { IwpcProtocolError } from '../errors';
import { createPeer } from '../peer';
import type { HeartbeatOptions, PeerHandle } from '../peer';
import { createMemoryTransportPair } from '../transport';
import type {
  MemoryTransportOptions,
  MemoryTransportPair,
  Transport
} from '../transport';
import type { JsonRpcMessage } from '../wire';

/**
 * A parent window and the child page it talks to, without a DOM: the
 * window handshake as the model sees it. The handshake path is FIFO per
 * sending page and delivers a result to whichever child page is alive; every
 * accepted `$/connect` gets a new in-memory transport pair (R1), whose
 * control handle the test can use. The child page can reload (its peer gets
 * `pagehide`, a new page with a new peer starts) or vanish silently.
 */
export interface WindowPairOptions {
  readonly parentServe?: Implementation<ContractDefinition> | undefined;
  readonly childServe?: Implementation<ContractDefinition> | undefined;
  readonly parentRemote?: ContractDefinition | undefined;
  readonly childRemote?: ContractDefinition | undefined;
  readonly timeout?: number | undefined;
  readonly handshakeTimeout?: number | undefined;
  readonly connectRetryInterval?: number | undefined;
  readonly heartbeat?: HeartbeatOptions | undefined;
  /** Options for every session pair (e.g. `silentClose`). */
  readonly session?: MemoryTransportOptions | undefined;
  /** Hold handshake messages until the test delivers them. */
  readonly holdHandshake?: boolean | undefined;
}

interface Posted {
  readonly page: number;
  readonly data: unknown;
}

interface PostedResult {
  readonly data: unknown;
  readonly transport: Transport | undefined;
}

export interface WindowPair {
  readonly parent: PeerHandle<ContractDefinition>;
  /** The current child page's peer. */
  readonly child: PeerHandle<ContractDefinition>;
  /** Every child page's peer, oldest first. */
  readonly children: readonly PeerHandle<ContractDefinition>[];
  /** Session pairs in creation order: `[parent end, child end]`. */
  readonly sessions: readonly MemoryTransportPair[];
  readonly parentErrors: IwpcProtocolError[];
  readonly childErrors: IwpcProtocolError[];
  /** Handshake messages held (with `holdHandshake`). */
  readonly toParent: Posted[];
  readonly toChild: PostedResult[];
  deliverToParent(index?: number): void;
  deliverToChild(index?: number): void;
  /** `pagehide` on the current page (its peer is disposed), then a new page loads. */
  reload(): PeerHandle<ContractDefinition>;
  /**
   * The current page disappears silently: its handshake goes quiet and its
   * end of the session closes. Use with `session: { silentClose: true }` so
   * the parent is not told.
   */
  vanish(): void;
}

export function windowPair(options: WindowPairOptions = {}): WindowPair {
  const sessions: MemoryTransportPair[] = [];
  const toParent: Posted[] = [];
  const toChild: PostedResult[] = [];
  const parentErrors: IwpcProtocolError[] = [];
  const childErrors: IwpcProtocolError[] = [];
  const children: PeerHandle<ContractDefinition>[] = [];
  const childEnds = new WeakMap<Transport, Transport>();
  const childDeliver = new Map<
    number,
    (data: unknown, offer?: SessionOffer) => void
  >();
  let parentDeliver: ((data: unknown) => void) | undefined;
  let alive = 0; // the page that is alive; -1 when it vanished
  let held = options.holdHandshake ?? false;

  const sendToParent = (posted: Posted): void => {
    if (held) {
      toParent.push(posted);
      return;
    }
    queueMicrotask(() => parentDeliver?.(posted.data));
  };
  const sendToChild = (result: PostedResult): void => {
    if (held) {
      toChild.push(result);
      return;
    }
    queueMicrotask(() => deliverResult(result));
  };
  const deliverResult = (result: PostedResult): void => {
    const deliver = childDeliver.get(alive);
    if (deliver === undefined) return;
    const end =
      result.transport === undefined
        ? undefined
        : childEnds.get(result.transport);
    deliver(result.data, end === undefined ? undefined : { open: () => end });
  };

  const parentHandshake: Handshake = {
    start(deliver) {
      parentDeliver = deliver;
    },
    createSession() {
      const pair = createMemoryTransportPair(options.session);
      sessions.push(pair);
      childEnds.set(pair[0], pair[1]);
      return pair[0];
    },
    post(message: JsonRpcMessage, session?: Transport) {
      sendToChild({ data: message, transport: session });
    },
    close() {
      parentDeliver = undefined;
    }
  };

  const childHandshake = (page: number): Handshake => ({
    start(deliver) {
      childDeliver.set(page, deliver);
    },
    post(message: JsonRpcMessage) {
      if (alive !== page) return;
      sendToParent({ page, data: message });
    },
    close() {
      childDeliver.delete(page);
    }
  });

  const common = {
    timeout: options.timeout ?? 1_000,
    handshakeTimeout: options.handshakeTimeout ?? 5_000,
    connectRetryInterval: options.connectRetryInterval ?? 50,
    heartbeat: options.heartbeat
  };

  const parent = createPeer({
    ...common,
    role: 'parent',
    remote: options.childRemote ?? {},
    serve: options.parentServe,
    handshake: parentHandshake,
    onProtocolError: (error) => parentErrors.push(error)
  });

  const startChild = (page: number): PeerHandle<ContractDefinition> => {
    const child = createPeer({
      ...common,
      role: 'child',
      remote: options.parentRemote ?? {},
      serve: options.childServe,
      handshake: childHandshake(page),
      onProtocolError: (error) => childErrors.push(error)
    });
    children.push(child);
    return child;
  };
  startChild(0);

  return {
    parent,
    get child() {
      const last = children[children.length - 1];
      if (last === undefined) throw new Error('no child page');
      return last;
    },
    children,
    sessions,
    parentErrors,
    childErrors,
    toParent,
    toChild,
    deliverToParent(index = 0) {
      const [posted] = toParent.splice(index, 1);
      if (posted !== undefined) parentDeliver?.(posted.data);
    },
    deliverToChild(index = 0) {
      const [result] = toChild.splice(index, 1);
      if (result !== undefined) deliverResult(result);
    },
    reload() {
      const page = children.length - 1;
      children[page]?.close(); // pagehide: `$/bye` when connected
      childDeliver.delete(page);
      alive = page + 1;
      return startChild(page + 1);
    },
    vanish() {
      const page = children.length - 1;
      childDeliver.delete(page);
      alive = -1;
      // The page's session end goes away without telling anyone.
      const last = sessions[sessions.length - 1];
      if (last !== undefined) last[1].close();
    }
  };
}
