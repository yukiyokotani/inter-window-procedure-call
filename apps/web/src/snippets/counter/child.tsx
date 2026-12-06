import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useRef, useState } from 'react';

import { childApi, parentApi } from './contract';

// A count that handlers can change and read back (`add` returns the new total).
function useCounter() {
  const total = useRef(0);
  const [count, setCount] = useState(0);
  const [add] = useState(() => (by: number) => {
    total.current += by;
    setCount(total.current);
    return total.current;
  });
  return { count, add };
}

export function Child() {
  const { count, add } = useCounter();

  const iwpc = useIwpc({
    serve: implement(childApi, {
      increment: () => void add(1),
      // `by` is already validated: a positive integer.
      add: ({ by }) => add(by)
    })
  });
  // Finds the opener, the parent frame or the noopener channel by itself.
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  return (
    <>
      <p>
        Count {count}, parent {state}
      </p>
      <button
        disabled={state !== 'connected'}
        onClick={() => parent?.notify.increment()}
      >
        Increment parent
      </button>
    </>
  );
}
