import { createIwpc, implement, type PeerStatus } from '@silurus/iwpc';

import { dialogApi, parentApi } from './contract';

// A question the parent is waiting on. The page shows it and calls `answer`.
export type Request =
  | { kind: 'color'; answer: (value: string | null) => void }
  | { kind: 'confirm'; message: string; answer: (value: boolean) => void }
  | { kind: 'text'; prompt: string; answer: (value: string | null) => void };

export type DialogView = {
  show: (request: Request) => void;
  // The parent aborted its call: nobody is waiting for an answer any more.
  cancelled: () => void;
  parent: (state: PeerStatus) => void;
};

export function startDialog(view: DialogView) {
  // A handler returns a promise, so it can wait for the user. The parent
  // aborting its call fires `signal`.
  const ask = <T>(
    signal: AbortSignal,
    show: (answer: (value: T) => void) => void
  ) =>
    new Promise<T>((answer) => {
      show(answer);
      signal.addEventListener('abort', view.cancelled, { once: true });
    });

  const iwpc = createIwpc(window, {
    serve: implement(dialogApi, {
      pickColor: (_, { signal }) =>
        ask<string | null>(signal, (answer) =>
          view.show({ kind: 'color', answer })
        ),
      confirm: ({ message }, { signal }) =>
        ask<boolean>(signal, (answer) =>
          view.show({ kind: 'confirm', message, answer })
        ),
      enterText: ({ prompt }, { signal }) =>
        ask<string | null>(signal, (answer) =>
          view.show({ kind: 'text', prompt, answer })
        )
    })
  });

  iwpc.parent({ remote: parentApi }).then(
    (parent) => {
      parent.onStateChange(view.parent);
      view.parent(parent.state);
    },
    () => view.parent('closed') // no parent answered, or dispose() came first
  );

  return { dispose: () => iwpc.dispose() };
}
