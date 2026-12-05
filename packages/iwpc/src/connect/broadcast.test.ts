import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';

import { defineContract, implement } from '../contract';
import type { ContractDefinition, Implementation } from '../contract';
import { IwpcConnectionLostError } from '../errors';
import { createPeer } from '../peer';
import type { Peer, PeerHandle } from '../peer';
import {
  childBroadcastHandshake,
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
