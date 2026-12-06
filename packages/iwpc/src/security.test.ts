import * as v from 'valibot';
import { afterEach, describe, expect, it } from 'vitest';

import { CONNECTION_PARAM, handshakeChannelName } from './connect/broadcast';
import { defineContract } from './contract';
import {
  IwpcProtocolError,
  IwpcRemoteError,
  errorFromResponse
} from './errors';
import { createIwpc } from './iwpc';
import type { Iwpc } from './iwpc';

/**
 * Findings of the external review (#82) about what a hostile page can make
 * a window do. Each test failed before its fix.
 */

const parentApi = defineContract({ ping: { result: v.string() } });

const instances: Iwpc[] = [];
const channels: BroadcastChannel[] = [];
afterEach(() => {
  for (const i of instances.splice(0)) i.dispose();
  for (const c of channels.splice(0)) c.close();
});

/** A child window at `href`, with an opener and/or a parent frame. */
function childWindow(
  href: string,
  kind: { opener?: boolean; framed?: boolean } = {}
) {
  const posted: unknown[] = [];
  const other = {
    postMessage: (message: unknown) => void posted.push(message),
    closed: false
  };
  const url = new URL(href);
  const host: Record<string, unknown> = {
    origin: url.origin,
    location: { href, origin: url.origin },
    opener: kind.opener === true ? other : null,
    addEventListener() {},
    removeEventListener() {}
  };
  host['parent'] = kind.framed === true ? other : host;
  return { window: host as unknown as Window, posted };
}

/** Records `$/connect` posts on the broadcast handshake channel for `id`. */
function listenBroadcast(id: string): unknown[] {
  const got: unknown[] = [];
  const channel = new BroadcastChannel(handshakeChannelName('iwpc', id));
  channel.onmessage = (event) => got.push(event.data);
  channels.push(channel);
  return got;
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('#82 finding 1: the URL parameter cannot redirect parent()', () => {
  for (const kind of [{ opener: true }, { framed: true }]) {
    it(`a window with ${kind.opener === true ? 'an opener' : 'a parent frame'} ignores ?${CONNECTION_PARAM}= and uses it`, async () => {
      const got = listenBroadcast('evil');
      const { window, posted } = childWindow(
        `https://app.example/widget?${CONNECTION_PARAM}=evil`,
        kind
      );
      const iwpc = createIwpc(window, { handshakeTimeout: 300 });
      instances.push(iwpc);
      iwpc
        .parent({ remote: parentApi, origin: 'https://bank.example' })
        .catch(() => {});
      await wait(150);
      expect(got).toEqual([]);
      expect(posted.length).toBeGreaterThan(0);
    });
  }

  it('a noopener child refuses a parent origin other than its own', async () => {
    const got = listenBroadcast('n1');
    const { window } = childWindow(
      `https://app.example/widget?${CONNECTION_PARAM}=n1`
    );
    const iwpc = createIwpc(window, { handshakeTimeout: 300 });
    instances.push(iwpc);
    await expect(
      iwpc.parent({ remote: parentApi, origin: 'https://bank.example' })
    ).rejects.toBeInstanceOf(TypeError);
    await wait(50);
    expect(got).toEqual([]);
  });

  it('a noopener child with no origin (or its own) still uses the channel', async () => {
    const got = listenBroadcast('n2');
    const { window } = childWindow(
      `https://app.example/widget?${CONNECTION_PARAM}=n2`
    );
    const iwpc = createIwpc(window, { handshakeTimeout: 300 });
    instances.push(iwpc);
    iwpc
      .parent({ remote: parentApi, origin: 'https://app.example' })
      .catch(() => {});
    await wait(150);
    expect(got.length).toBeGreaterThan(0);
  });
});

describe('#82 finding 18: no unvalidated value in an error', () => {
  it('IwpcRemoteError.data keeps only the name', () => {
    const error = errorFromResponse('m', 'remote', {
      code: -32000,
      message: 'boom',
      data: { name: 'TypeError', secret: { deep: [1, 2, 3] }, toJSON: 'x' }
    });
    expect(error).toBeInstanceOf(IwpcRemoteError);
    expect((error as IwpcRemoteError).data).toEqual({ name: 'TypeError' });
    expect((error as IwpcRemoteError).remoteName).toBe('TypeError');
    const bare = errorFromResponse('m', 'remote', {
      code: 5,
      message: 'x',
      data: [1, 2]
    }) as IwpcRemoteError;
    expect(bare.data).toEqual({});
  });

  it('IwpcProtocolError.detail keeps plain facts, never params or results', () => {
    const error = new IwpcProtocolError('unknownNotification', 'x', {
      jsonrpc: '2.0',
      method: 'log',
      params: { payload: 'untrusted' },
      id: 'a'.repeat(1_000)
    });
    expect(error.detail).toEqual({ method: 'log', id: 'a'.repeat(200) });
    const rejected = errorFromResponse('m', 'protocol', {
      code: -32600,
      message: 'Invalid request',
      data: { anything: true }
    }) as IwpcProtocolError;
    expect(rejected.detail).toEqual({
      code: -32600,
      message: 'Invalid request'
    });
    const issues = new IwpcProtocolError('invalidNotificationParams', 'x', {
      method: 'log',
      issues: [{ message: 'bad', path: ['a', { key: 'b' }], input: { raw: 1 } }]
    });
    expect(issues.detail).toEqual({
      method: 'log',
      issues: [{ message: 'bad', path: ['a'] }]
    });
  });
});
