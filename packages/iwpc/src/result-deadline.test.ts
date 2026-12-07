import * as v from 'valibot';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { defineContract, implement } from './contract';
import type { ContractDefinition, Implementation } from './contract';
import {
  IwpcAbortError,
  IwpcConnectionLostError,
  IwpcDisposedError,
  IwpcTimeoutError
} from './errors';
import { createIwpc } from './iwpc';
import type { Iwpc } from './iwpc';
import type { Peer } from './peer';
import { createMemoryTransportPair } from './transport';

/**
 * #50: a result is validated after the call's timer was cleared; the call
 * still ends at its deadline and when the peer closes.
 */

const served = defineContract({ get: { result: v.number() } });
const never = {
  '~standard': {
    version: 1 as const,
    vendor: 'test',
    validate: () => new Promise<never>(() => {})
  }
};
const remote = defineContract({ get: { result: never } });
const none = defineContract({});

const instances: Iwpc[] = [];
beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
  vi.useRealTimers();
});

async function connected(
  callerHost: Window = window
): Promise<Peer<typeof remote>> {
  const [a, b] = createMemoryTransportPair();
  const callee = createIwpc(window, {
    serve: implement(served, {
      get: () => 1
    }) as unknown as Implementation<ContractDefinition>
  });
  const caller = createIwpc(callerHost);
  instances.push(callee, caller);
  const pp = caller.connect(a, { remote, role: 'parent' });
  void callee.connect(b, { remote: none, role: 'child' });
  await vi.advanceTimersByTimeAsync(0);
  return pp;
}

describe('a result whose validation never settles (#50)', () => {
  it('rejects with IwpcTimeoutError at the call deadline', async () => {
    const peer = await connected();
    const outcome = peer.call.get({ timeout: 500 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(499);
    let settled = false;
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toBeInstanceOf(IwpcTimeoutError);
  });

  it('rejects with IwpcDisposedError when the peer closes first', async () => {
    const peer = await connected();
    const outcome = peer.call.get({ timeout: 10_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    peer.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toBeInstanceOf(IwpcDisposedError);
  });
});

describe('a call whose result is being validated is still pending (#82, finding 13)', () => {
  it("the caller's signal still aborts it", async () => {
    const peer = await connected();
    const controller = new AbortController();
    const outcome = peer.call
      .get({ timeout: 10_000, signal: controller.signal })
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    controller.abort('stop');
    expect(await outcome).toBeInstanceOf(IwpcAbortError);
  });

  it('the page going into the back/forward cache rejects it, as the other calls (SuspendIsQuiet)', async () => {
    const target = new EventTarget();
    const host = Object.assign(target, {
      location: window.location,
      origin: window.location.origin,
      navigator: window.navigator
    }) as unknown as Window;
    const peer = await connected(host);
    const outcome = peer.call.get({ timeout: 10_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    target.dispatchEvent(
      Object.assign(new Event('pagehide'), { persisted: true })
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toBeInstanceOf(IwpcConnectionLostError);
    // Nothing is left running in the frozen page.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('the other side going away rejects it with IwpcConnectionLostError, not IwpcDisposedError', async () => {
    const peer = await connected();
    const outcome = peer.call.get({ timeout: 10_000 }).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(10);
    // The callee's instance goes away (its page closed).
    instances[instances.length - 2]!.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(await outcome).toBeInstanceOf(IwpcConnectionLostError);
  });
});
