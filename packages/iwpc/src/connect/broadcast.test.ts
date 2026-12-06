import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { IwpcConnectionLostError } from '../errors';
import { createPeer } from '../peer';
import type { Peer, PeerHandle } from '../peer';
import {
  childBroadcastHandshake,
  connectionClaim,
  handshakeChannelName,
  parentBroadcastHandshake,
  sessionChannelName
} from './broadcast';

/** Real `BroadcastChannel`s (Node's), real timers. */

const api = defineContract({
  echo: { params: v.object({ s: v.string() }), result: v.string() },
  hang: { result: v.number() }
});
const serve = implement(api, {
  echo: ({ s }) => s,
  hang: () => new Promise<number>(() => {})
}) as unknown as Implementation<ContractDefinition>;
type Remote = Peer<typeof api>;

const common = {
  remote: api,
  serve,
  timeout: 2_000,
  handshakeTimeout: 2_000,
  connectRetryInterval: 20
};

const handles: PeerHandle<ContractDefinition>[] = [];
const channels: BroadcastChannel[] = [];
afterEach(() => {
  for (const h of handles.splice(0)) h.close();
  for (const c of channels.splice(0)) c.close();
});

function start(role: 'parent' | 'child', id: string) {
  const handle = createPeer({
    ...common,
    role,
    handshake:
      role === 'parent'
        ? parentBroadcastHandshake('test', id)
        : childBroadcastHandshake('test', id)
  });
  handles.push(handle);
  return handle;
}

function spy(name: string): unknown[] {
  const channel = new BroadcastChannel(name);
  channels.push(channel);
  const seen: unknown[] = [];
  channel.addEventListener('message', (e) =>
    seen.push((e as MessageEvent).data)
  );
  return seen;
}

const until = async (check: () => boolean, ms = 1_000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 5));
  }
};

describe('broadcast handshake', () => {
  it('connects on <channel>:<connectionId> and runs the session on <channel>:<connectionId>:<connect id> (R1)', async () => {
    const id = crypto.randomUUID();
    const handshakeLog = spy(handshakeChannelName('test', id));
    const parent = start('parent', id);
    const child = start('child', id);
    await Promise.all([parent.ready, child.ready]);
    const connect = handshakeLog.find(
      (m) => (m as { method?: string }).method === '$/connect'
    ) as { id: string };
    expect(connect).toBeDefined();
    const sessionLog = spy(sessionChannelName('test', id, connect.id));
    await expect(
      (parent.peer as unknown as Remote).call.echo({ s: 'a' })
    ).resolves.toBe('a');
    await expect(
      (child.peer as unknown as Remote).call.echo({ s: 'b' })
    ).resolves.toBe('b');
    // Session traffic never touched the handshake channel.
    expect(
      handshakeLog.every(
        (m) =>
          (m as { method?: string; result?: unknown }).method === '$/connect' ||
          'result' in (m as object)
      )
    ).toBe(true);
    expect(sessionLog.length).toBeGreaterThanOrEqual(4);
  });

  it('a call made right after connecting reaches the child (the child listens before the parent can send)', async () => {
    const id = crypto.randomUUID();
    const parent = start('parent', id);
    start('child', id);
    const peer = (await parent.ready) as unknown as Remote;
    await expect(peer.call.echo({ s: 'first' })).resolves.toBe('first');
  });

  it('a reload moves the session to a new channel: the old page’s traffic cannot reach it', async () => {
    const id = crypto.randomUUID();
    const parent = start('parent', id);
    const page1 = start('child', id);
    await Promise.all([parent.ready, page1.ready]);
    const pending = (parent.peer as unknown as Remote).call.hang();
    page1.close(); // pagehide: $/bye
    await expect(pending).rejects.toBeInstanceOf(IwpcConnectionLostError);
    await until(() => parent.peer.state === 'reconnecting');
    const page2 = start('child', id);
    await page2.ready;
    await until(() => parent.peer.state === 'connected');
    await expect(
      (parent.peer as unknown as Remote).call.echo({ s: 'page 2' })
    ).resolves.toBe('page 2');
  });

  it('closes the handshake channel and unused session channels with the peer', async () => {
    const id = crypto.randomUUID();
    const child = start('child', id);
    await new Promise((r) => setTimeout(r, 30));
    child.close();
    expect(child.peer.state).toBe('closed');
    // A parent that starts now finds nobody: the child no longer listens.
    const parent = createPeer({
      ...common,
      handshakeTimeout: 100,
      role: 'parent',
      handshake: parentBroadcastHandshake('test', id)
    });
    await expect(parent.ready).rejects.toThrow();
  });
});

describe('connectionClaim: one live page per noopener connection (#39)', () => {
  /** A LockManager with `ifAvailable` only, shared by the "tabs" given it. */
  function fakeLocks() {
    const held = new Set<string>();
    const locks = {
      request(
        name: string,
        _options: { ifAvailable: boolean },
        callback: (lock: unknown) => Promise<void> | undefined
      ): Promise<unknown> {
        if (held.has(name)) return Promise.resolve(callback(null));
        held.add(name);
        const done = callback({ name });
        return Promise.resolve(done).finally(() => held.delete(name));
      }
    };
    const tab = () => ({ navigator: { locks } }) as unknown as Window;
    return { tab, held };
  }

  it('lets one page hold a connection, and the next once it lets go', async () => {
    const { tab, held } = fakeLocks();
    const a = connectionClaim(tab(), 'iwpc', 'X');
    const b = connectionClaim(tab(), 'iwpc', 'X');
    expect(await a.take()).toBe(true);
    expect(await b.take()).toBe(false);
    // Another connection id is another lock.
    expect(await connectionClaim(tab(), 'iwpc', 'Y').take()).toBe(true);
    a.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(held.has('iwpc-connection:iwpc:X')).toBe(false);
    expect(await b.take()).toBe(true);
  });

  it('is taken again after a release (back/forward cache), unless another page took it', async () => {
    const { tab } = fakeLocks();
    const a = connectionClaim(tab(), 'iwpc', 'X');
    const b = connectionClaim(tab(), 'iwpc', 'X');
    expect(await a.take()).toBe(true);
    expect(await a.take()).toBe(true); // already held: no second lock
    a.release();
    await new Promise((r) => setTimeout(r, 0));
    expect(await b.take()).toBe(true);
    expect(await a.take()).toBe(false);
  });

  it('enforces nothing where there are no Web Locks', async () => {
    const bare = {} as Window;
    expect(await connectionClaim(bare, 'iwpc', 'X').take()).toBe(true);
    expect(await connectionClaim(bare, 'iwpc', 'X').take()).toBe(true);
  });
});
