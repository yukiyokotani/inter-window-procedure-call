import { implement } from '@silurus/iwpc';
import { createParent, createWindowIwpc } from '@silurus/iwpc/solid';
import { createSignal } from 'solid-js';

import { childApi, parentApi } from './contract';

// Call it in the body of the child page's root component.
export function createChild() {
  const [lastLine, setLastLine] = createSignal('');

  // One per window: created after mount, disposed with the component.
  const iwpc = createWindowIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        setLastLine(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc()` is the instance.
  const { peer: parent, state } = createParent(iwpc, { remote: parentApi });

  const log = () => parent()?.notify.log({ line: 'clicked' });

  // In JSX: <button disabled={state() !== 'connected'} onClick={log}>
  return { state, lastLine, log };
}
