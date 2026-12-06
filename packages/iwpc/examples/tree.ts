import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

const iwpc = createIwpc(window, {
  serve: implement(parentApi, { log: ({ line }) => console.log(line) }),
  // Asked before this window is closed by a request; `false` refuses.
  onCloseRequest: () => !hasUnsavedWork()
});

export async function openEditor(): Promise<void> {
  // 'bound' (the default for open()): it closes when this page ends for
  // good or reloads. 'detached': it becomes a root instead.
  const editor = await iwpc.open('/editor.html', {
    remote: childApi,
    lifetime: 'bound'
  });
  console.log(editor.windowId, iwpc.children.length);

  // Asks the editor and its bound descendants first; any of them may refuse.
  const result = await editor.closeWindow();
  if (!result.closed && result.reason === 'refused') {
    console.log('kept open by', result.by.at(-1));
  }
}

// The windows below this one, each asked for its own children.
export async function printTree(): Promise<void> {
  console.log(JSON.stringify(await iwpc.tree(), null, 2));
}

declare function hasUnsavedWork(): boolean;
