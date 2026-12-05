import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { dialogApi, parentApi } from './contract';

export function Child() {
  const [confirming, setConfirming] = useState<{
    message: string;
    answer: (ok: boolean) => void;
  } | null>(null);

  const iwpc = useIwpc({
    // Served from the first render on: the parent may call the moment `open()` resolves.
    serve: implement(dialogApi, {
      confirm: ({ message }, { signal }) =>
        new Promise<boolean>((answer) => {
          setConfirming({ message, answer });
          // The parent aborted its call: take the dialog down.
          signal.addEventListener('abort', () => setConfirming(null));
        }),
      pickColor: () => Promise.resolve(null),
      enterText: () => Promise.resolve(null)
    })
  });
  useParent(iwpc, { remote: parentApi });

  if (confirming === null) return <p>Waiting for the parent…</p>;
  return (
    <>
      <p>{confirming.message}</p>
      <button onClick={() => confirming.answer(true)}>Confirm</button>
      <button onClick={() => confirming.answer(false)}>Cancel</button>
    </>
  );
}
