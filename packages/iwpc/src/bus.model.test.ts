// @vitest-environment node
/**
 * The guarantees of `bus()` (docs/DESIGN.md, "Bus"), checked exhaustively
 * on the real `createBus` against a simulated `BroadcastChannel`.
 *
 * A bus keeps no protocol state: it posts, and it validates and dispatches
 * what arrives. Its guarantees therefore come from two places: the platform
 * (a `BroadcastChannel` delivers a message at most once to every _other_
 * open channel object of the same name, never to the sender, nothing after
 * `close()`) and `bus.ts` (validation on receipt; nothing dispatched after
 * `close()`, also when a validation was in flight). The simulation offers
 * exactly the platform's guarantee and no more: deliveries happen in any
 * order (across and within senders) and validations finish in any order. A
 * depth-first search runs every interleaving of three emits (two valid, one
 * invalid), one `close()` and every delivery and validation they cause, and
 * checks each run:
 *
 * - AtMostOnce: a bus dispatches a message at most once.
 * - NoSelfDelivery: a bus never dispatches its own emit; other names see nothing.
 * - QuietAfterClose: nothing is dispatched or reported by a closed bus.
 * - ValidatedOnly: only valid payloads reach listeners, as the schema's
 *   output; an invalid one is reported (`onProtocolError`) at most once.
 * - Delivered: a valid message reaches every other bus of the name that
 *   stays open (the platform delivers, and the bus drops nothing).
 * - No ordering across senders is promised, and none is checked.
 *
 * Window A has two buses of the name on one channel (`createBusChannel`,
 * as two `iwpc.bus()` calls of one instance; #82, finding 20): A2 never
 * dispatches A's emits (one window: NoSelfDelivery), gets B's like A does
 * (Delivered), and A's own `close()` leaves it open (A2 stays open).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createBus, createBusChannel } from './bus';
import { defineContract } from './contract';
import type { StandardSchemaV1 } from './contract';
import type { IwpcProtocolError } from './errors';

type Pending = { readonly to: FakeChannel; readonly data: unknown };

class World {
  readonly channels: FakeChannel[] = [];
  readonly deliveries: Pending[] = [];
  readonly validations: (() => void)[] = [];
}

let world = new World();

class FakeChannel {
  readonly #listeners = new Set<(event: MessageEvent) => void>();
  closed = false;
  constructor(readonly name: string) {
    world.channels.push(this);
  }
  postMessage(data: unknown): void {
    if (this.closed) throw new DOMException('closed', 'InvalidStateError');
    for (const to of world.channels) {
      if (to !== this && to.name === this.name && !to.closed) {
        world.deliveries.push({ to, data: structuredClone(data) });
      }
    }
  }
  addEventListener(_type: 'message', l: (event: MessageEvent) => void): void {
    this.#listeners.add(l);
  }
  removeEventListener(
    _type: 'message',
    l: (event: MessageEvent) => void
  ): void {
    this.#listeners.delete(l);
  }
  close(): void {
    this.closed = true;
  }
  /** The platform: nothing reaches a closed channel. */
  deliver(data: unknown): void {
    if (this.closed) return;
    for (const l of [...this.#listeners]) l({ data } as MessageEvent);
  }
}

/** A Standard Schema whose validation finishes when the search says so. */
const tagged: StandardSchemaV1<
  { tag?: unknown; n?: unknown },
  { tag: string; n: number }
> = {
  '~standard': {
    version: 1,
    vendor: 'test',
    validate(value) {
      return new Promise((resolve) => {
        world.validations.push(() => {
          const v = value as { tag?: unknown; n?: unknown };
          resolve(
            typeof v.n === 'number' && typeof v.tag === 'string'
              ? { value: { tag: v.tag, n: v.n * 10 } }
              : { issues: [{ message: 'n must be a number' }] }
          );
        });
      });
    }
  }
};
const contract = defineContract({ ping: { params: tagged } });

type Log = { bus: string; tag: string; n: number }[];

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

type Action = { readonly label: string; run(): void };

/** Mutant: window A's second bus gets a channel of its own. */
let separateChannels = false;

/**
 * One run: replays `choices` (indices into the enabled actions at each
 * point) and returns what happened plus the actions still enabled.
 */
async function replay(choices: readonly number[]) {
  world = new World();
  const received: Log = [];
  const errors: { bus: string; at: number }[] = [];
  const closedAt = new Map<string, number>();
  let time = 0;
  const make = (name: string, id: string) => {
    const bus = createBus(name, contract, (e: IwpcProtocolError) => {
      if (e.reason === 'invalidNotificationParams')
        errors.push({ bus: id, at: time });
    });
    bus.on.ping((p) => {
      received.push({ bus: id, tag: p.tag, n: p.n });
      if (closedAt.has(id)) received.push({ bus: `${id}!`, tag: p.tag, n: 0 });
    });
    return bus;
  };
  const windowA = createBusChannel('n', (e: IwpcProtocolError) => {
    if (e.reason === 'invalidNotificationParams')
      errors.push({ bus: 'A*', at: time });
  });
  const a = windowA.open(contract);
  a.on.ping((p) => received.push({ bus: 'A', tag: p.tag, n: p.n }));
  // The mutant: a channel of its own, as each `bus()` call had before.
  const a2 = separateChannels
    ? createBus('n', contract)
    : windowA.open(contract);
  a2.on.ping((p) => received.push({ bus: 'A2', tag: p.tag, n: p.n }));
  const b = make('n', 'B');
  make('other', 'C');
  const once = {
    emitA1: true,
    emitA2: true,
    emitB: true,
    closeB: true
  };
  const enabled = (): Action[] => {
    const out: Action[] = [];
    if (once.emitA1)
      out.push({
        label: 'A emits a1',
        run: () => {
          once.emitA1 = false;
          a.emit.ping({ tag: 'a1', n: 1 });
        }
      });
    if (once.emitA2)
      out.push({
        label: 'A emits an invalid a2',
        run: () => {
          once.emitA2 = false;
          a.emit.ping({ tag: 'a2', n: 'x' } as never);
        }
      });
    if (once.emitB && !closedAt.has('B'))
      out.push({
        label: 'B emits b1',
        run: () => {
          once.emitB = false;
          b.emit.ping({ tag: 'b1', n: 2 });
        }
      });
    if (once.closeB)
      out.push({
        label: 'B closes',
        run: () => {
          once.closeB = false;
          closedAt.set('B', time);
          b.close();
        }
      });
    world.deliveries.forEach((d, i) =>
      out.push({
        label: `deliver to ${d.to.name}`,
        run: () => {
          world.deliveries.splice(i, 1);
          d.to.deliver(d.data);
        }
      })
    );
    world.validations.forEach((finish, i) =>
      out.push({
        label: `validation ${i} finishes`,
        run: () => {
          world.validations.splice(i, 1);
          finish();
        }
      })
    );
    return out;
  };
  const trace: string[] = [];
  for (const choice of choices) {
    const action = enabled()[choice];
    if (action === undefined) throw new Error('bad replay');
    time += 1;
    trace.push(action.label);
    action.run();
    await flush();
  }
  const next = enabled().length;
  return { received, errors, closedAt, next, trace, emittedB: !once.emitB };
}

function check(run: Awaited<ReturnType<typeof replay>>): string[] {
  const bad: string[] = [];
  const count = (bus: string, tag: string) =>
    run.received.filter((r) => r.bus === bus && r.tag === tag).length;
  for (const bus of ['A', 'B'])
    for (const tag of ['a1', 'a2', 'b1'])
      if (count(bus, tag) > 1) bad.push(`AtMostOnce: ${bus} got ${tag} twice`);
  if (count('A', 'a1') + count('A', 'a2') + count('B', 'b1') > 0)
    bad.push('NoSelfDelivery: a bus got its own emit');
  if (count('A2', 'a1') + count('A2', 'a2') > 0)
    bad.push("NoSelfDelivery: a bus got its own window's emit");
  if (count('A2', 'b1') > 1) bad.push('AtMostOnce: A2 got b1 twice');
  if (run.received.some((r) => r.bus === 'C'))
    bad.push('NoSelfDelivery: another name got a message');
  if (run.received.some((r) => r.bus.endsWith('!')))
    bad.push('QuietAfterClose: a closed bus dispatched');
  const closedB = run.closedAt.get('B');
  if (
    closedB !== undefined &&
    run.errors.some((e) => e.bus === 'B' && e.at > closedB)
  )
    bad.push('QuietAfterClose: a closed bus reported');
  if (run.received.some((r) => r.tag === 'a2'))
    bad.push('ValidatedOnly: an invalid payload was dispatched');
  if (run.received.some((r) => r.n !== (r.tag === 'a1' ? 10 : 20)))
    bad.push('ValidatedOnly: not the schema output');
  if (run.errors.filter((e) => e.bus === 'B').length > 1)
    bad.push('ValidatedOnly: an invalid payload reported twice');
  if (closedB === undefined && count('B', 'a1') !== 1)
    bad.push('Delivered: B stayed open and missed a1');
  if (run.emittedB && count('A', 'b1') !== 1)
    bad.push('Delivered: A stayed open and missed b1');
  if (run.emittedB && count('A2', 'b1') !== 1)
    bad.push('Delivered: A2 stayed open and missed b1');
  return bad;
}

async function search(
  mutate?: () => void
): Promise<{ runs: number; failure?: string }> {
  let runs = 0;
  const visit = async (prefix: number[]): Promise<string | undefined> => {
    mutate?.();
    const run = await replay(prefix);
    if (run.next === 0) {
      runs += 1;
      const bad = check(run);
      return bad.length > 0
        ? `${bad.join('; ')}\n  ${run.trace.join('\n  ')}`
        : undefined;
    }
    for (let i = 0; i < run.next; i++) {
      const failure = await visit([...prefix, i]);
      if (failure !== undefined) return failure;
    }
    return undefined;
  };
  const failure = await visit([]);
  return failure === undefined ? { runs } : { runs, failure };
}

afterEach(() => vi.unstubAllGlobals());

describe('bus guarantees, every interleaving', () => {
  it('hold in every run', async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    const result = await search();
    expect(result.failure).toBeUndefined();
    // Every run ended in a state with nothing left to do.
    expect(result.runs).toBe(44_548);
  }, 120_000);

  // The checks can fail: an environment that breaks the platform's
  // guarantee is caught (the bus has nothing of its own to stop it).
  it('catches a duplicated delivery (mutant platform)', async () => {
    class Twice extends FakeChannel {
      override postMessage(data: unknown): void {
        super.postMessage(data);
        super.postMessage(data);
      }
    }
    vi.stubGlobal('BroadcastChannel', Twice);
    expect((await search()).failure).toMatch(/AtMostOnce/);
  }, 120_000);

  it("catches a window's second bus on a channel of its own (the per-call bus of #82, finding 20)", async () => {
    vi.stubGlobal('BroadcastChannel', FakeChannel);
    separateChannels = true;
    try {
      expect((await search()).failure).toMatch(/NoSelfDelivery/);
    } finally {
      separateChannels = false;
    }
  }, 120_000);

  it('catches delivery to the sender (mutant platform)', async () => {
    class Echo extends FakeChannel {
      override postMessage(data: unknown): void {
        super.postMessage(data);
        world.deliveries.push({ to: this, data: structuredClone(data) });
      }
    }
    vi.stubGlobal('BroadcastChannel', Echo);
    expect((await search()).failure).toMatch(/NoSelfDelivery/);
  }, 120_000);
});
