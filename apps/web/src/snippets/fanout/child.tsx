import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { childApi, parentApi } from './contract';

export function Child() {
  const [count, setCount] = useState(0);
  const iwpc = useIwpc({
    serve: implement(childApi, { increment: () => setCount((c) => c + 1) })
  });
  useParent(iwpc, { remote: parentApi });

  return <p>Count {count}</p>;
}
