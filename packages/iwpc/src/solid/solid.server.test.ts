// @vitest-environment node
import * as solid from 'solid-js';
import { createRoot } from 'solid-js';
import { expect, it } from 'vitest';

import { events, fakePeer, fakeTree, parentApi } from '../test-helpers/binding';

// Runs against the server build of Solid 2 (the default project: what Node
// resolves `solid-js` to) and of Solid 1 (the `solid-1-server` project).
it('runs against the server build of the Solid major the project names', () => {
  expect('flush' in solid ? '2' : '1').toBe(process.env['IWPC_SOLID_MAJOR']);
  expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
});

// The solid entry imports, and every primitive runs, with no `window` and
// no `BroadcastChannel` use.
it('every primitive runs on a server with no DOM', async () => {
  const {
    createWindowIwpc,
    createParent,
    createPeerState,
    createBus,
    createBusListener
  } = await import('.');
  const fake = fakePeer('connected');
  const rendered = createRoot((dispose) => {
    const iwpc = createWindowIwpc();
    const { peer, state, error } = createParent(iwpc, { remote: parentApi });
    const own = createPeerState(peer);
    const given = createPeerState(fake.peer);
    const bus = createBus(iwpc, 'ssr', events);
    createBusListener(bus, 'tick', () => {});
    // On a client build this would run the effects, and `createWindowIwpc`
    // would fail for lack of a `window`: a server build runs none.
    if ('flush' in solid) solid.flush();
    const text = [
      iwpc() === null ? 'null' : 'iwpc',
      state(),
      String(error()),
      String(own()),
      String(given()),
      bus() === null ? 'null' : 'bus'
    ].join('|');
    dispose();
    return text;
  });
  expect(rendered).toBe('null|connecting|null|undefined|undefined|null');
  // Nothing subscribed to the peer that was passed in.
  expect(fake.listeners.size).toBe(0);
});

// #82 finding 20(4): the claim was that an explicit `host` makes Solid
// create an instance on a server. It does not: the instance is created in
// an effect, and a server build runs none.
it('createWindowIwpc with an explicit host creates nothing on a server', async () => {
  const { createWindowIwpc } = await import('.');
  let listened = 0;
  const host = {
    addEventListener: () => listened++,
    removeEventListener: () => {}
  } as unknown as Window;
  const value = createRoot((dispose) => {
    const iwpc = createWindowIwpc({ host });
    if ('flush' in solid) solid.flush();
    const current = iwpc();
    dispose();
    return current;
  });
  expect(value).toBeNull();
  expect(listened).toBe(0);
});

it('the tree primitives give their fallbacks and add no guard on a server', async () => {
  const { createChildren, createWindowTree, createCloseGuard } =
    await import('.');
  const fake = fakeTree();
  const text = createRoot((dispose) => {
    const children = createChildren(fake.iwpc);
    const tree = createWindowTree(fake.iwpc);
    createCloseGuard(fake.iwpc, () => false);
    if ('flush' in solid) solid.flush();
    const out = `${children().length}|${tree() === undefined ? 'undefined' : 'tree'}`;
    dispose();
    return out;
  });
  expect(text).toBe('0|undefined');
  expect(fake.guards.size).toBe(0);
  expect(fake.asked()).toBe(0);
});
