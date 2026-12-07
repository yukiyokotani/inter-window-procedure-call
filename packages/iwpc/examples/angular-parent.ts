import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { defineContract } from '@silurus/iwpc';
import type { Peer } from '@silurus/iwpc';
import {
  injectBus,
  injectBusListener,
  injectIwpc,
  injectPeerState
} from '@silurus/iwpc/angular';
import * as v from 'valibot';

import { childApi } from './contract';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

@Component({
  selector: 'app-parent',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button (click)="open()">
      {{ childState() === undefined ? 'Open child' : 'Child ' + childState() }}
    </button>
    <button (click)="goDark()">{{ theme() }}</button>
  `
})
export class ParentComponent {
  readonly iwpc = injectIwpc();

  // The parent opens windows from event handlers, so it keeps the peer in
  // a signal.
  readonly child = signal<Peer<typeof childApi> | null>(null);
  readonly childState = injectPeerState(this.child); // undefined until there is a peer

  // A bus shared by every same-origin window that opens 'app-events'.
  readonly theme = signal<'light' | 'dark'>('light');
  readonly bus = injectBus(this.iwpc, 'app-events', events);

  constructor() {
    injectBusListener(this.bus, 'themeChanged', ({ theme }) =>
      this.theme.set(theme)
    );
  }

  async open(): Promise<void> {
    const iwpc = this.iwpc();
    if (iwpc !== null) {
      this.child.set(await iwpc.open('/child/', { remote: childApi }));
    }
  }

  goDark(): void {
    this.bus()?.emit.themeChanged({ theme: 'dark' });
  }
}
