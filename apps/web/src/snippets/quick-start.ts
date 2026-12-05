import { createIwpc, defineContract, implement } from '@silurus/iwpc';
import * as v from 'valibot';

// contract.ts: shared by both windows. Any Standard Schema library works.
const childApi = defineContract({
  greet: { params: v.object({ name: v.string() }), result: v.string() }
});
const parentApi = defineContract({
  log: { params: v.object({ line: v.string() }) } // no result: notification
});

// Parent page (call `open` from a click: it opens the popup).
export async function openChild() {
  const iwpc = createIwpc(window, {
    serve: implement(parentApi, { log: ({ line }) => console.log(line) })
  });
  const child = await iwpc.open('./child/', { remote: childApi });
  const greeting = await child.call.greet({ name: 'Ada' }, { timeout: 5_000 });
  console.log(greeting);
}

// Child page: the popup, an iframe or a noopener window; found automatically.
export async function connectToParent() {
  const iwpc = createIwpc(window, {
    serve: implement(childApi, { greet: ({ name }) => `Hello, ${name}!` })
  });
  const parent = await iwpc.parent({ remote: parentApi });
  parent.notify.log({ line: 'child is ready' });
}
