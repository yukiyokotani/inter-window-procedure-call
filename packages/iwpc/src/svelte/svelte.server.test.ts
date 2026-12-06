import { render } from 'svelte/server';
import { expect, it } from 'vitest';

import { fakePeer } from '../test-helpers/binding';
import App from './fixtures/App.svelte';
import { createAppStores } from './fixtures/stores';

// The `svelte-5-server` project: Node, no `window`, components compiled for
// the server. The svelte entry imports, and a component that reads every
// store with `$store` renders, without creating or subscribing to anything.
it('a component using every store renders on a server with no DOM', () => {
  expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
  const stores = createAppStores();
  const fake = fakePeer('connected');
  stores.child.set(fake.peer);
  const { body } = render(App, { props: { stores } });
  const text = (id: string): string | undefined =>
    new RegExp(`data-testid="${id}"[^>]*>([^<]*)<`).exec(body)?.[1];
  expect(text('iwpc')).toBe('null');
  expect(text('parent')).toBe('connecting|null|null');
  expect(text('bus')).toBe('null');
  expect(text('child')).toBe('undefined');
  // Nothing subscribed to the peer that was passed in.
  expect(fake.listeners.size).toBe(0);
});
