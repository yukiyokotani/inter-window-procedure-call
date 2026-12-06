import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { implement } from '@silurus/iwpc';
import { injectIwpc, injectParent } from '@silurus/iwpc/angular';

import { childApi, parentApi } from './contract';

@Component({
  selector: 'app-child',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button [disabled]="parent.state() !== 'connected'" (click)="log()">
      {{ parent.state() }} {{ lastLine() }}
    </button>
  `
})
export class ChildComponent {
  readonly lastLine = signal('');

  // One per window: created after the first render, disposed with the
  // component.
  readonly iwpc = injectIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        this.lastLine.set(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc()` is the instance.
  // `peer`, `state` and `error` are signals.
  readonly parent = injectParent(this.iwpc, { remote: parentApi });

  log(): void {
    this.parent.peer()?.notify.log({ line: 'clicked' });
  }
}
