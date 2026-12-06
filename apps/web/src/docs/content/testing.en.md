`@silurus/iwpc/testing` exports `createMemoryTransportPair()`: the two ends of an in-memory pipe. Connect them with `iwpc.connect(…, { role })` and your handlers and contracts run through the real protocol without a browser window or a popup.

The pipe behaves like a real port in the ways that matter for tests:

- Delivery is asynchronous and ordered.
- Values are structured-cloned.
- A control handle lets a test hold, drop or delay messages.

This example is run by the package's own test suite:

<!-- example: testing.test.ts -->

`createIwpc` takes a `Window`. happy-dom or jsdom is enough: the window is used only for `pagehide` and, in the window modes, `postMessage`.

## What this does not test {#limits}

The in-memory pipe exercises contracts, handlers, validation, timeouts and cancellation. It does not exercise the browser: `window.open`, popup blocking, origin checks, and the back/forward cache need a real browser. The library tests those itself in Chromium, Firefox and WebKit; for your own app, an end-to-end test with real windows is the way to cover them.
