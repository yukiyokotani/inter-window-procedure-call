import { createIwpc, implement } from '@silurus/iwpc';

import { childApi, parentApi } from './contract';

const iwpc = createIwpc(window, {
  serve: implement(childApi, {
    // `name` has been validated by the contract's schema.
    greet: ({ name }) => `Hello, ${name}!`
  })
});

// Finds the opener, the parent frame or the noopener channel by itself.
const parent = await iwpc.parent({ remote: parentApi });
parent.notify.log({ line: 'child is ready' });
