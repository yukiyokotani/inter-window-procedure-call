import { IwpcAbortError } from '@silurus/iwpc';
import { useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';

import { dialogApi } from './contract';

export function Parent() {
  const iwpc = useIwpc();
  const [answer, setAnswer] = useState('');

  const confirm = async () => {
    if (iwpc === null) return;
    const controller = new AbortController(); // call controller.abort() to cancel
    const dialog = await iwpc.open('./child/', {
      remote: dialogApi,
      noopener: true, // BroadcastChannel session, own event loop
      width: 520,
      height: 540
    });
    try {
      // Typed from the contract; the child's handler can run for minutes.
      const ok = await dialog.call.confirm(
        { message: 'Delete every file in /tmp?' },
        { timeout: 300_000, signal: controller.signal }
      );
      setAnswer(ok ? 'confirmed' : 'cancelled');
    } catch (error) {
      // Aborting also tells the child's handler (`ctx.signal`).
      setAnswer(error instanceof IwpcAbortError ? 'aborted' : String(error));
    } finally {
      dialog.close();
    }
  };

  return <button onClick={confirm}>Confirm… {answer}</button>;
}
