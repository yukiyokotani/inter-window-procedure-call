import {
  createIwpc,
  type CallOptions,
  type Peer,
  type PeerStatus
} from '@silurus/iwpc';

import { dialogApi } from './contract';

type Dialog = Peer<typeof dialogApi>;

// What the page shows: the state of the dialog that is open.
export type ParentView = { dialog: (state: PeerStatus) => void };

export function startParent(
  view: ParentView,
  options: { childUrl: string; noopener: boolean }
) {
  const iwpc = createIwpc(window);

  // Opens the popup, awaits the answer to `ask`, closes the popup. Aborting
  // `signal` rejects with IwpcAbortError and tells the dialog's handler.
  async function run<T>(
    kind: 'color' | 'confirm' | 'text',
    signal: AbortSignal,
    ask: (dialog: Dialog, options: CallOptions) => Promise<T>
  ): Promise<T> {
    const dialog = await iwpc.open(`${options.childUrl}?kind=${kind}`, {
      remote: dialogApi,
      // true: no window reference, so the session is a BroadcastChannel.
      noopener: options.noopener,
      width: 520,
      height: 540,
      features: 'top=80,left=720',
      signal
    });
    dialog.onStateChange(view.dialog);
    view.dialog(dialog.state);
    try {
      // The handler runs until the user answers, so the timeout is long.
      return await ask(dialog, { timeout: 5 * 60 * 1000, signal });
    } finally {
      dialog.close(); // the answer is in, or the call failed
    }
  }

  return {
    // Typed from the contract: string | null, boolean, string | null.
    pickColor: (signal: AbortSignal) =>
      run('color', signal, (dialog, o) => dialog.call.pickColor(o)),
    confirm: (message: string, signal: AbortSignal) =>
      run('confirm', signal, (dialog, o) =>
        dialog.call.confirm({ message }, o)
      ),
    enterText: (prompt: string, signal: AbortSignal) =>
      run('text', signal, (dialog, o) => dialog.call.enterText({ prompt }, o)),
    dispose: () => iwpc.dispose()
  };
}
