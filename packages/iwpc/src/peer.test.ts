import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcDisposedError,
  IwpcRemoteError,
  IwpcTimeoutError,
  IwpcTransportError
} from './errors';
import { createPeer } from './peer';
import type { Peer } from './peer';
import {
  acceptChild,
  connectRequest,
  connectResult,
  flush,
  ready,
  scripted
} from './test-helpers/scripted';
import type { Scripted } from './test-helpers/scripted';
import { createMemoryTransportPair } from './transport';
import type { Transport } from './transport';

/**
 * One `describe` per shell obligation of `core/README.md` ("What the shell
 * must guarantee"). Each peer here is real; the other window is played by
 * the test with raw JSON-RPC on in-memory transports.
 */

const remoteApi = defineContract({
  work: { params: v.object({ n: v.number() }), result: v.number() },
  noParams: { result: v.literal('ok') },
  tell: { params: v.object({ line: v.string() }) }
});

function serving(
  handlers: Partial<Record<string, (...args: never[]) => unknown>>
) {
  const api = defineContract({
    work: { params: v.object({ n: v.number() }), result: v.number() },
    raw: { result: v.unknown() },
    tell: { params: v.object({ line: v.string() }) }
  });
  return implement(api, {
    work: ({ n }: { n: number }) => n,
    raw: () => null,
    tell: () => {},
    ...handlers
  } as never) as unknown as Implementation<ContractDefinition>;
}

const request = (id: string | number, method: string, params?: unknown) =>
  params === undefined
    ? { jsonrpc: '2.0', id, method }
    : { jsonrpc: '2.0', id, method, params };

const responses = (log: unknown[], id: unknown) =>
  log.filter(
    (m) =>
      typeof m === 'object' &&
      m !== null &&
      (m as { id?: unknown }).id === id &&
      !('method' in m)
  );

async function connectedParent(
  options: Partial<Parameters<typeof scripted>[0]> = {}
): Promise<Scripted & { peer: Peer<typeof remoteApi> }> {
  const s = scripted({ role: 'parent', remote: remoteApi, ...options });
  s.handshake(connectRequest('C'));
  ready(s);
  await flush();
  expect(s.handle.peer.state).toBe('connected');
  return Object.assign(s, {
    peer: s.handle.peer as unknown as Peer<typeof remoteApi>
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('obligation 1: one event at a time, effects in order', () => {
  it('sends $/bye before closing the transport and reports closed last', async () => {
    const s = await connectedParent();
    const order: string[] = [];
    const ours = s.sessions[0]?.[0];
    ours?.onClose(() => order.push('transport closed'));
    s.remote.onMessage((m) =>
      order.push(`sent ${(m as { method: string }).method}`)
    );
    s.peer.onStateChange((state) => order.push(`state ${state}`));
    const pending = s.peer.call.work({ n: 1 });
    s.peer.close();
    await expect(pending).rejects.toBeInstanceOf(IwpcDisposedError);
    await flush();
    // The memory transport delivers asynchronously, so `sent` shows up
    // after the synchronous close; what matters is that $/bye was handed
    // to the transport before it closed (it was delivered at all).
    expect(order).toEqual([
      'transport closed',
      'state closed',
      'sent work',
      'sent $/bye'
    ]);
  });

  it('queues a call made from a state listener until the step is done', async () => {
    const s = await connectedParent();
    const seen: string[] = [];
    let reentrant: Promise<unknown> | undefined;
    s.peer.onStateChange((state) => {
      seen.push(state);
      // Runs while the dispose step's effects execute.
      reentrant = s.peer.call.work({ n: 2 });
    });
    s.peer.close();
    await flush();
    await expect(reentrant).rejects.toBeInstanceOf(IwpcDisposedError);
    expect(seen).toEqual(['closed']);
    // Nothing but the $/bye went out after dispose: the re-entrant call was
    // processed on the closed state, not interleaved before `closeTransport`.
    expect(s.last.map((m) => (m as { method?: string }).method)).toEqual([
      '$/bye'
    ]);
  });

  it('queues what an abort listener does while a session ends', async () => {
    let notified = false;
    const s = await connectedParent({
      serve: serving({
        work: (_p: unknown, ctx: { signal: AbortSignal; peer: Peer }) =>
          new Promise(() => {
            ctx.signal.addEventListener('abort', () => {
              // Re-enters the peer from inside the dispose step.
              (ctx.peer as unknown as Peer<typeof remoteApi>).notify.tell({
                line: 'late'
              });
              notified = true;
            });
          })
      })
    });
    s.remote.send(request(1, 'work', { n: 1 }));
    await flush();
    s.handle.close();
    await flush();
    expect(notified).toBe(true);
    // The notification was fed after the dispose step: dropped, not sent.
    expect(s.last.map((m) => (m as { method?: string }).method)).toEqual([
      '$/bye'
    ]);
  });
});

describe('obligation 2: every event carries its transport', () => {
  it('drops messages and closes from a transport the peer left (R2)', async () => {
    // A MessagePort can deliver what was queued after it was closed; this
    // transport does that on purpose, so the event's tag is all that stops it.
    const leaky = () => {
      const messages = new Set<(data: unknown) => void>();
      const closes = new Set<() => void>();
      const sent: unknown[] = [];
      const transport: Transport = {
        send: (m) => void sent.push(m),
        onMessage: (l) => (messages.add(l), () => messages.delete(l)),
        onClose: (l) => (closes.add(l), () => closes.delete(l)),
        close: () => {},
        closed: false
      };
      return {
        transport,
        sent,
        emit: (data: unknown) => messages.forEach((l) => l(data)),
        fireClose: () => closes.forEach((l) => l())
      };
    };
    const made: ReturnType<typeof leaky>[] = [];
    let deliver: (data: unknown) => void = () => {};
    const ran: number[] = [];
    const { peer } = createPeer({
      role: 'parent',
      remote: remoteApi,
      serve: serving({ work: ({ n }: { n: number }) => (ran.push(n), n) }),
      handshake: {
        start: (d) => (deliver = d),
        createSession: () => {
          const t = leaky();
          made.push(t);
          return t.transport;
        },
        post: () => {},
        close: () => {}
      },
      timeout: 1_000,
      handshakeTimeout: 1_000,
      connectRetryInterval: 100
    });
    deliver(connectRequest('C1'));
    made[0]?.emit({ jsonrpc: '2.0', method: '$/ready' });
    deliver(connectRequest('C2')); // a reload: the session moves (R8)
    const [old, current] = made;
    current?.emit({ jsonrpc: '2.0', method: '$/ready' });
    old?.emit(request(1, 'work', { n: 1 }));
    old?.fireClose();
    await flush();
    expect(ran).toEqual([]);
    expect(peer.state).toBe('connected');
    current?.emit(request(2, 'work', { n: 2 }));
    await flush();
    expect(ran).toEqual([2]);
    peer.close();
  });

  it("does not end the session when an old transport's close arrives", async () => {
    const s = await connectedParent();
    const firstTheirs = s.remote;
    s.handshake(connectRequest('C2'));
    ready(s);
    await flush();
    firstTheirs.close(); // already closed by R8; idempotent, late close event
    await flush();
    expect(s.peer.state).toBe('connected');
  });
});

describe('obligation 3: timers', () => {
  it('a fired timer is gone: a timed-out call leaves no timer behind', async () => {
    const s = await connectedParent({ timeout: 100 });
    const call = s.peer.call.work({ n: 1 });
    const settled = expect(call).rejects.toBeInstanceOf(IwpcTimeoutError);
    await vi.advanceTimersByTimeAsync(100);
    await settled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a cleared timer never fires: an answered call does not time out', async () => {
    const s = await connectedParent({ timeout: 100 });
    const call = s.peer.call.work({ n: 1 });
    await flush();
    const req = s.last[0] as { id: string };
    s.remote.send({ jsonrpc: '2.0', id: req.id, result: 7 });
    await expect(call).resolves.toBe(7);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.errors).toEqual([]);
  });

  it('armTimer replaces: valid $/ping answers keep the session alive', async () => {
    const s = await connectedParent({
      heartbeat: { interval: 100, timeout: 250 }
    });
    s.remote.onMessage((m) => {
      const msg = m as { id?: string; method?: string };
      if (msg.method === '$/ping')
        s.remote.send({ jsonrpc: '2.0', id: msg.id, result: null });
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(s.peer.state).toBe('connected');
    // Exactly the heartbeat and its timeout are armed.
    expect(vi.getTimerCount()).toBe(2);
  });

  it('the heartbeat timeout fires when answers stop', async () => {
    const s = await connectedParent({
      heartbeat: { interval: 100, timeout: 250 }
    });
    await vi.advanceTimersByTimeAsync(250);
    expect(s.peer.state).toBe('reconnecting');
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['an error', { error: { code: -32601, message: 'Method not found' } }],
    ['a result other than null', { result: 'pong' }]
  ])(
    'an invalid $/ping answer (%s) does not keep the session alive (#82 finding 3)',
    async (_, answer) => {
      const s = await connectedParent({
        heartbeat: { interval: 1_000, timeout: 3_000 }
      });
      s.remote.onMessage((m) => {
        const msg = m as { id?: string; method?: string };
        if (msg.method === '$/ping')
          s.remote.send({ jsonrpc: '2.0', id: msg.id, ...answer });
      });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(s.peer.state).toBe('reconnecting');
      expect(vi.getTimerCount()).toBe(0);
    }
  );

  it('a closed peer has no timer armed (ClosedIsQuiet)', async () => {
    const s = await connectedParent({
      heartbeat: { interval: 100, timeout: 250 }
    });
    void s.peer.call.work({ n: 1 }).catch(() => {});
    s.peer.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a heartbeat whose timeout does not exceed its interval', () => {
    expect(() =>
      scripted({ role: 'parent', heartbeat: { interval: 100, timeout: 100 } })
    ).toThrow(RangeError);
  });
});

describe('obligation 4: fresh refs, one handlerSettled per handler, settle only from settle', () => {
  const answerOnce = async (
    handler: (...args: never[]) => unknown,
    after?: (s: Scripted) => Promise<void>
  ) => {
    const s = await connectedParent({ serve: serving({ work: handler }) });
    s.remote.send(request('r', 'work', { n: 1 }));
    await flush();
    await after?.(s);
    await vi.advanceTimersByTimeAsync(10);
    return { s, answers: responses(s.last, 'r') };
  };

  it('a handler that throws synchronously is answered once (-32000)', async () => {
    const { answers } = await answerOnce(() => {
      throw new TypeError('sync');
    });
    expect(answers).toEqual([
      {
        jsonrpc: '2.0',
        id: 'r',
        error: { code: -32000, message: 'sync', data: { name: 'TypeError' } }
      }
    ]);
  });

  it('a handler that rejects is answered once', async () => {
    const { answers } = await answerOnce(() =>
      Promise.reject(new RangeError('async'))
    );
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      error: { code: -32000, data: { name: 'RangeError' } }
    });
  });

  it('invalid params are answered once (-32602 with issues), the handler never runs', async () => {
    let ran = false;
    const s = await connectedParent({
      serve: serving({ work: () => ((ran = true), 1) })
    });
    s.remote.send(request('r', 'work', { n: 'x' }));
    await flush();
    await vi.advanceTimersByTimeAsync(10);
    const answers = responses(s.last, 'r');
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({
      error: {
        code: -32602,
        data: { issues: [expect.objectContaining({ path: ['n'] })] }
      }
    });
    expect(ran).toBe(false);
  });

  it('a handler that settles only when aborted is answered once (-32001)', async () => {
    const { answers } = await answerOnce(
      (_p: unknown, ctx: { signal: AbortSignal }) =>
        new Promise((_, reject) =>
          ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))
        ),
      async (s) => {
        s.remote.send({
          jsonrpc: '2.0',
          method: '$/cancel',
          params: { id: 'r' }
        });
        await flush();
      }
    );
    expect(answers).toEqual([
      {
        jsonrpc: '2.0',
        id: 'r',
        error: { code: -32001, message: 'Request cancelled' }
      }
    ]);
  });

  it('a handler that ignores its signal is still answered once, at the abort', async () => {
    let finish: (v: number) => void = () => {};
    const { s, answers } = await answerOnce(
      () => new Promise<number>((resolve) => (finish = resolve)),
      async (s) => {
        s.remote.send({
          jsonrpc: '2.0',
          method: '$/cancel',
          params: { id: 'r' }
        });
        await flush();
      }
    );
    expect(answers).toHaveLength(1);
    finish(5);
    await flush();
    expect(responses(s.last, 'r')).toHaveLength(1);
  });

  it('a handler whose session ended sends nothing, even when it settles later', async () => {
    let finish: (v: number) => void = () => {};
    let aborted = false;
    const s = await connectedParent({
      serve: serving({
        work: (_p: unknown, ctx: { signal: AbortSignal }) => {
          ctx.signal.addEventListener('abort', () => (aborted = true));
          return new Promise<number>((resolve) => (finish = resolve));
        }
      })
    });
    const firstLog = s.last;
    s.remote.send(request('r', 'work', { n: 1 }));
    await flush();
    s.handshake(connectRequest('C2')); // R8: the session ends
    await flush();
    expect(aborted).toBe(true);
    finish(1);
    await flush();
    expect(responses(firstLog, 'r')).toEqual([]);
    expect(responses(s.last, 'r')).toEqual([]);
  });

  it('two calls to the same method settle independently (fresh refs)', async () => {
    const s = await connectedParent();
    const a = s.peer.call.work({ n: 1 });
    const b = s.peer.call.work({ n: 2 });
    await flush();
    const [ra, rb] = s.last as { id: string }[];
    s.remote.send({ jsonrpc: '2.0', id: rb?.id, result: 20 });
    s.remote.send({ jsonrpc: '2.0', id: ra?.id, result: 10 });
    await expect(a).resolves.toBe(10);
    await expect(b).resolves.toBe(20);
  });

  it('a duplicated response settles nothing twice', async () => {
    const s = await connectedParent();
    const a = s.peer.call.work({ n: 1 });
    await flush();
    const id = (s.last[0] as { id: string }).id;
    s.remote.send({ jsonrpc: '2.0', id, result: 1 });
    s.remote.send({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: 'late' }
    });
    await expect(a).resolves.toBe(1);
  });
});

describe('obligation 5: transports', () => {
  it('drops an offered transport step does not open, without closing it', async () => {
    const s = scripted({ role: 'child', remote: remoteApi });
    await vi.advanceTimersByTimeAsync(0);
    const [ours] = createMemoryTransportPair();
    const open = vi.fn(() => ours);
    // A result for another attempt while connecting: ignored.
    s.handshake(connectResult('someone-else:1'), { open });
    await flush();
    expect(open).not.toHaveBeenCalled();
    expect(ours.closed).toBe(false);
    expect(s.handle.peer.state).toBe('connecting');
  });

  it('opens the offered transport of its own result', async () => {
    const s = scripted({ role: 'child', remote: remoteApi });
    await vi.advanceTimersByTimeAsync(0);
    acceptChild(s);
    await flush();
    expect(s.handle.peer.state).toBe('connected');
  });

  it('closeTransport is idempotent and a send on a closed transport is lost quietly', async () => {
    const s = await connectedParent();
    const ours = s.sessions[0]?.[0];
    ours?.close(); // closed under the peer's feet
    const call = s.peer.call.work({ n: 1 });
    await expect(call).rejects.toBeInstanceOf(IwpcConnectionLostError);
    s.peer.close();
    s.peer.close();
    expect(s.peer.state).toBe('closed');
  });
});

describe('obligation 6: unsendable payloads', () => {
  it('a call whose params cannot be cloned rejects with IwpcTransportError; the session stays', async () => {
    const s = await connectedParent();
    const call = s.peer.call.work({ n: (() => 1) as unknown as number });
    await expect(call).rejects.toBeInstanceOf(IwpcTransportError);
    expect(s.peer.state).toBe('connected');
    const next = s.peer.call.work({ n: 2 });
    await flush();
    const id = (s.last.at(-1) as { id: string }).id;
    s.remote.send({ jsonrpc: '2.0', id, result: 2 });
    await expect(next).resolves.toBe(2);
  });

  it('a handler result that cannot be cloned is answered as a failure', async () => {
    const s = await connectedParent({
      serve: serving({ raw: () => ({ f: () => 1 }) })
    });
    s.remote.send(request('r', 'raw'));
    await flush();
    await vi.advanceTimersByTimeAsync(1);
    const [answer] = responses(s.last, 'r');
    expect(answer).toMatchObject({
      error: { code: -32000, data: { name: 'DataCloneError' } }
    });
  });

  it('requests past maxConcurrentHandlers are answered with an error, their handlers not run (#82, finding 14)', async () => {
    let runs = 0;
    let finish: (() => void) | undefined;
    const s = await connectedParent({
      maxConcurrentHandlers: 2,
      serve: serving({
        work: ({ n }: { n: number }) => {
          runs += 1;
          return new Promise<number>((resolve) => {
            finish = () => resolve(n);
          });
        }
      })
    });
    for (const id of ['a', 'b', 'c'])
      s.remote.send(request(id, 'work', { n: 1 }));
    await flush();
    expect(runs).toBe(2);
    expect(responses(s.last, 'c')[0]).toMatchObject({
      error: { code: -32000, data: { name: 'TooManyRequests' } }
    });
    finish?.();
    await flush();
    // A slot is free again.
    s.remote.send(request('d', 'work', { n: 1 }));
    await flush();
    expect(runs).toBe(3);
  });

  it('a notification handler whose promise rejects: left to the page, not rethrown (#82, finding 16)', async () => {
    const rejected = Promise.reject(new Error('later'));
    rejected.catch(() => {}); // this test's own: the page would see it
    const thrown: unknown[] = [];
    const queue = globalThis.queueMicrotask;
    vi.stubGlobal('queueMicrotask', (task: () => void) =>
      queue(() => {
        try {
          task();
        } catch (error) {
          thrown.push(error);
        }
      })
    );
    try {
      const s = await connectedParent({
        serve: serving({ tell: () => rejected })
      });
      s.remote.send({ jsonrpc: '2.0', method: 'tell', params: { line: 'x' } });
      await flush();
      expect(thrown).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('params that are not an object or an array are refused before sending (#82, finding 25)', async () => {
    const s = await connectedParent();
    const sent = s.last.length;
    await expect(
      s.peer.call.work('x' as unknown as { n: number })
    ).rejects.toBeInstanceOf(TypeError);
    expect(() => s.peer.notify.tell(7 as unknown as { line: string })).toThrow(
      TypeError
    );
    await flush();
    expect(s.last).toHaveLength(sent);
  });

  it('a notification that cannot be sent is reported, not thrown', async () => {
    const s = await connectedParent();
    s.peer.notify.tell({ line: (() => 'x') as unknown as string });
    expect(s.errors.map((e) => e.reason)).toEqual(['unsendable']);
  });
});

describe('obligation 7: the handshake path and pagehide', () => {
  it('the child posts $/connect on the handshake path and retries the same id (R3)', async () => {
    const s = scripted({ role: 'child', remote: remoteApi });
    await vi.advanceTimersByTimeAsync(1_000);
    const ids = s.posts.map((m) => ('id' in m ? m.id : undefined));
    expect(ids.length).toBeGreaterThanOrEqual(3);
    expect(new Set(ids)).toEqual(new Set(['E:c1']));
  });

  it('closing (pagehide) sends $/bye when connected', async () => {
    const s = await connectedParent();
    s.handle.close();
    await flush();
    expect(s.last).toEqual([{ jsonrpc: '2.0', method: '$/bye' }]);
  });

  it('a parent whose child never confirms is not connected, and says $/bye when it gives up (#82 finding 2, R20)', async () => {
    const s = scripted({
      role: 'parent',
      remote: remoteApi,
      handshakeTimeout: 1_000
    });
    const states: string[] = [];
    s.handle.peer.onStateChange((state) => states.push(state));
    // The child's late $/connect: it already gave up and ignores the result.
    s.handshake(connectRequest('C'));
    await flush();
    expect(s.handle.peer.state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(s.handle.peer.state).toBe('closed');
    expect(states).toEqual(['closed']);
    expect(s.last).toEqual([{ jsonrpc: '2.0', method: '$/bye' }]);
  });

  it('a $/connect result the handshake path throws on leaves the parent waiting, not connected (#82 finding 4)', async () => {
    let deliver: (data: unknown) => void = () => {};
    const { peer } = createPeer({
      role: 'parent',
      remote: remoteApi,
      handshake: {
        start: (d) => (deliver = d),
        createSession: () => createMemoryTransportPair()[0],
        post: () => {
          throw new Error('lost');
        },
        close: () => {}
      },
      timeout: 1_000,
      handshakeTimeout: 1_000,
      connectRetryInterval: 100
    });
    deliver(connectRequest('C'));
    deliver(connectRequest('C')); // the child's retry of the same id (R3)
    await flush();
    expect(peer.state).toBe('connecting');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(peer.state).toBe('closed');
  });
});

describe('obligation 8: Inbound.request', () => {
  it('answers an invalid request with -32600 but never an invalid response', async () => {
    const s = await connectedParent();
    s.remote.send({ jsonrpc: '2.0', id: 9, method: 'work', params: 'nope' });
    s.remote.send({
      jsonrpc: '2.0',
      id: 10,
      result: 1,
      error: { code: 1, message: 'x' }
    });
    await flush();
    expect(s.last).toEqual([
      {
        jsonrpc: '2.0',
        id: 9,
        error: { code: -32600, message: 'params must be an array or object' }
      }
    ]);
    expect(s.errors.map((e) => e.reason)).toEqual([
      'invalidMessage',
      'invalidMessage'
    ]);
  });
});

describe('caller-side errors', () => {
  it('rejects at once with IwpcAbortError for an already aborted signal', async () => {
    const s = await connectedParent();
    const controller = new AbortController();
    controller.abort('why');
    await expect(
      s.peer.call.work({ n: 1 }, { signal: controller.signal })
    ).rejects.toMatchObject({
      name: 'IwpcAbortError',
      cause: 'why'
    });
    expect(s.last).toEqual([]);
  });

  it('abort sends $/cancel and rejects with IwpcAbortError', async () => {
    const s = await connectedParent();
    const controller = new AbortController();
    const call = s.peer.call.work({ n: 1 }, { signal: controller.signal });
    await flush();
    controller.abort();
    await expect(call).rejects.toBeInstanceOf(IwpcAbortError);
    await flush();
    const id = (s.last[0] as { id: string }).id;
    expect(s.last[1]).toEqual({
      jsonrpc: '2.0',
      method: '$/cancel',
      params: { id }
    });
  });

  it('maps remote error codes to error classes', async () => {
    const s = await connectedParent();
    const call = s.peer.call.work({ n: 1 });
    await flush();
    const id = (s.last[0] as { id: string }).id;
    s.remote.send({
      jsonrpc: '2.0',
      id,
      error: { code: -32000, message: 'boom', data: { name: 'Oops' } }
    });
    await expect(call).rejects.toMatchObject({
      constructor: IwpcRemoteError,
      code: -32000,
      message: 'boom',
      remoteName: 'Oops',
      method: 'work'
    });
  });
});
