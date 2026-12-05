import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

// One iwpc per window. `serve` is what this window offers to its peers.
const iwpc = createIwpc(window, {
  serve: implement(parentApi, {
    log: ({ line }) => console.log(`child: ${line}`)
  })
});

async function openChild(): Promise<void> {
  // Call it from a click: open() calls window.open() for you.
  const child = await iwpc.open('/child/', { remote: childApi });
  const greeting = await child.call.greet({ name: 'Ada' }); // string
  console.log(greeting);
}

document.querySelector('button')?.addEventListener('click', () => {
  void openChild();
});
