import { TransportCore, toTransportError } from './core';
import type { Transport } from './transport';

export type MemoryDirection = 'a->b' | 'b->a';

export interface MemoryTransportOptions {
  /** `structuredClone` every message on send, so non-cloneable payloads fail like they do on real ports. Default `true`. */
  clone?: boolean;
  /** Start in held mode: nothing is delivered until the test calls `control.release()` or `control.deliver()`. Default `false`. */
  hold?: boolean;
  /**
   * When one side closes, the peer is not told (no `onClose`; its `send`
   * still succeeds and messages to the closed side vanish). Models a window
   * that disappears without a close signal. Default `false`.
   */
  silentClose?: boolean;
}

export interface PendingMessage {
  readonly id: number;
  readonly data: unknown;
}

/**
 * Test handle for the messages that were sent but not yet delivered, per
 * direction. In automatic mode a message is pending only until its microtask
 * runs; in held mode (`hold: true` or `hold()`) it stays pending until the
 * test acts. All methods are synchronous; delivery calls the receiver's
 * listeners before returning. Messages addressed to a closed side are
 * discarded, and an unknown id throws.
 */
export interface MemoryControl {
  /** Queued messages in current delivery order. */
  pending(direction: MemoryDirection): readonly PendingMessage[];
  /** Delivers the message with `id` (default: the oldest), skipping anything before it. Returns whether something was delivered. */
  deliver(direction: MemoryDirection, id?: number): boolean;
  /** Delivers everything pending in `direction` in order. */
  deliverAll(direction: MemoryDirection): void;
  /** Discards a pending message. */
  drop(direction: MemoryDirection, id: number): void;
  /** Queues a second copy right after `id`; returns the copy's id. */
  duplicate(direction: MemoryDirection, id: number): number;
  /** Puts the listed ids first, in the given order; unlisted ones follow in their old order. */
  reorder(direction: MemoryDirection, ids: readonly number[]): void;
  /** Switches to held mode for messages sent from now on. */
  hold(): void;
  /** Leaves held mode and delivers everything pending, both directions, in order. */
  release(): void;
}

export type MemoryTransportPair = readonly [Transport, Transport] & {
  readonly control: MemoryControl;
};

interface Side {
  readonly core: TransportCore;
  readonly transport: Transport;
}

export function createMemoryTransportPair(
  options: MemoryTransportOptions = {}
): MemoryTransportPair {
  const clone = options.clone ?? true;
  const silentClose = options.silentClose ?? false;
  let held = options.hold ?? false;
  let nextId = 1;
  const queues: Record<MemoryDirection, PendingMessage[]> = {
    'a->b': [],
    'b->a': []
  };
  const receivers: Record<MemoryDirection, () => TransportCore> = {
    'a->b': () => b.core,
    'b->a': () => a.core
  };

  const cloneOf = (message: unknown, transfer?: Transferable[]): unknown => {
    if (!clone) return message;
    try {
      return structuredClone(
        message,
        transfer && transfer.length > 0 ? { transfer } : undefined
      );
    } catch (error) {
      throw toTransportError(error, 'clone message');
    }
  };

  const deliverEntry = (
    direction: MemoryDirection,
    id: number | undefined
  ): boolean => {
    const queue = queues[direction];
    const index =
      id === undefined ? 0 : queue.findIndex((entry) => entry.id === id);
    const entry = queue[index];
    if (entry === undefined) return false;
    queue.splice(index, 1);
    receivers[direction]().emitMessage(entry.data);
    return true;
  };

  const enqueue = (direction: MemoryDirection, data: unknown): number => {
    const id = nextId++;
    queues[direction].push({ id, data });
    scheduleIfAuto(direction, id);
    return id;
  };

  const scheduleIfAuto = (direction: MemoryDirection, id: number): void => {
    if (held) return;
    queueMicrotask(() => {
      if (!held) deliverEntry(direction, id);
    });
  };

  const requireEntry = (direction: MemoryDirection, id: number): number => {
    const index = queues[direction].findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error(`No pending message ${id} in ${direction}`);
    return index;
  };

  const makeSide = (
    outgoing: MemoryDirection,
    incoming: MemoryDirection
  ): Side => {
    const core = new TransportCore();
    const transport: Transport = {
      send(message, transfer) {
        core.assertOpen();
        enqueue(outgoing, cloneOf(message, transfer));
      },
      onMessage: (listener) => core.onMessage(listener),
      onClose: (listener) => core.onClose(listener),
      close() {
        if (!core.finish()) return;
        queues[incoming].length = 0;
        if (silentClose) return;
        const peer = receivers[outgoing]();
        queueMicrotask(() => {
          queues[outgoing].length = 0;
          peer.finish();
        });
      },
      get closed() {
        return core.closed;
      }
    };
    return { core, transport };
  };

  const a = makeSide('a->b', 'b->a');
  const b = makeSide('b->a', 'a->b');

  const control: MemoryControl = {
    pending: (direction) =>
      queues[direction].map(({ id, data }) => ({ id, data })),
    deliver: (direction, id) => {
      if (id !== undefined) requireEntry(direction, id);
      return deliverEntry(direction, id);
    },
    deliverAll(direction) {
      while (deliverEntry(direction, undefined));
    },
    drop(direction, id) {
      queues[direction].splice(requireEntry(direction, id), 1);
    },
    duplicate(direction, id) {
      const index = requireEntry(direction, id);
      const original = queues[direction][index];
      if (original === undefined)
        throw new Error(`No pending message ${id} in ${direction}`);
      const copyId = nextId++;
      queues[direction].splice(index + 1, 0, {
        id: copyId,
        data: cloneOf(original.data)
      });
      scheduleIfAuto(direction, copyId);
      return copyId;
    },
    reorder(direction, ids) {
      const queue = queues[direction];
      const first = ids.map((id) => {
        const entry = queue[requireEntry(direction, id)];
        if (entry === undefined)
          throw new Error(`No pending message ${id} in ${direction}`);
        return entry;
      });
      const rest = queue.filter((entry) => !first.includes(entry));
      queue.splice(0, queue.length, ...first, ...rest);
    },
    hold() {
      held = true;
    },
    release() {
      held = false;
      for (const direction of ['a->b', 'b->a'] as const) {
        while (deliverEntry(direction, undefined));
      }
    }
  };

  return Object.assign([a.transport, b.transport] as const, { control });
}
