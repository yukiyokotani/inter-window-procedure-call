// @vitest-environment node
import '@angular/compiler';
import {
  ChangeDetectionStrategy,
  Component,
  provideZonelessChangeDetection
} from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { renderApplication } from '@angular/platform-server';
import { expect, it } from 'vitest';

import { events, fakePeer, parentApi } from '../test-helpers/binding';

// The angular entry imports, and a component that uses every function is
// rendered by @angular/platform-server, with no `window` and no
// `BroadcastChannel` use.
it('a component using every function renders on a server with no DOM', async () => {
  expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
  const {
    injectIwpc,
    injectParent,
    injectPeerState,
    injectBus,
    injectBusListener
  } = await import('.');
  const fake = fakePeer('connected');
  let created = 0;

  class AppComponent {
    readonly iwpc = injectIwpc();
    readonly parent = injectParent(this.iwpc, { remote: parentApi });
    readonly own = injectPeerState(this.parent.peer);
    readonly given = injectPeerState(fake.peer);
    readonly bus = injectBus(this.iwpc, 'ssr', events);
    constructor() {
      created++;
      injectBusListener(this.bus, 'tick', () => {});
    }
  }
  const App = Component({
    selector: 'iwpc-test-app',
    changeDetection: ChangeDetectionStrategy.OnPush,
    template:
      '{{ iwpc() === null ? "null" : "iwpc" }}|{{ parent.state() }}|{{ parent.error() }}|{{ own() }}|{{ given() }}|{{ bus() === null ? "null" : "bus" }}'
  })(AppComponent);

  const html = await renderApplication(
    (context) =>
      bootstrapApplication(
        App,
        { providers: [provideZonelessChangeDetection()] },
        context
      ),
    {
      document:
        '<html><head></head><body><iwpc-test-app></iwpc-test-app></body></html>',
      url: 'https://app.test/',
      allowedHosts: ['app.test']
    }
  );
  expect(created).toBe(1);
  expect(html).toMatch(
    /<iwpc-test-app[^>]*>null\|connecting\|\|\|\|null<\/iwpc-test-app>/
  );
  // Nothing subscribed to the peer that was passed in.
  expect(fake.listeners.size).toBe(0);
});
