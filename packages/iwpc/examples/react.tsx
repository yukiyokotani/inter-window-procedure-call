import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi, parentApi } from './contract';

export function Child() {
  const [lastLine, setLastLine] = useState('');

  // One per window: created after mount, disposed on unmount (StrictMode safe).
  const iwpc = useIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        setLastLine(`greeted ${name}`);
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame; `state` re-renders on every change.
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  return (
    <button
      disabled={state !== 'connected'}
      onClick={() => parent?.notify.log({ line: 'clicked' })}
    >
      {state} {lastLine}
    </button>
  );
}
