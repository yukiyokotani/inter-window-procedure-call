# IWPC — Inter-Window Procedure Call

[![npm](https://img.shields.io/npm/v/@silurus/iwpc.svg)](https://www.npmjs.com/package/@silurus/iwpc)
[![npm downloads](https://img.shields.io/npm/dm/@silurus/iwpc.svg)](https://www.npmjs.com/package/@silurus/iwpc)
[![bundle size](https://img.shields.io/bundlephobia/minzip/@silurus/iwpc?label=minzip)](https://bundlephobia.com/package/@silurus/iwpc)
[![license](https://img.shields.io/npm/l/@silurus/iwpc.svg)](./LICENSE)
[![CI](https://github.com/yukiyokotani/inter-window-procedure-call/actions/workflows/ci.yml/badge.svg)](https://github.com/yukiyokotani/inter-window-procedure-call/actions/workflows/ci.yml)

Type-safe RPC between browser windows, tabs, popups and iframes. Write a contract once with any [Standard Schema](https://standardschema.dev) library (zod, valibot, ArkType); both windows get typed calls, and every value that crosses the window boundary is validated. JSON-RPC 2.0 on the wire, `MessagePort` or `BroadcastChannel` underneath, timeouts and cancellation that reach the other window, and a connection that survives the other window reloading.

➡️ **[Live demo](https://iwpc.silurus.dev)** — counter sync, async return values (color picker / confirm / text input, with call cancellation) and a fan-out to several windows, each in both connection modes.

## Why

`window.postMessage` is fine for one-off events but does not scale to call/return:

- Nothing correlates a request with its response — you wire that yourself.
- Every payload is `unknown` until you narrow it, and nothing checks it.
- A reloaded or closed window leaves your promises hanging.
- `noopener` windows have no `window.opener`, so there is nothing to post to.

IWPC fills that gap. Use it when you spawn a popup, a detached tab or an iframe and want to call into it (or have it call back) without inventing a protocol, and you want both windows to agree on the shape of every call at compile time _and_ at run time.

## Features

- **Contracts, mandatory and validated.** The receiver validates params, the caller validates results; there is no unvalidated path.
- **Two connection modes, one API.** The default keeps `window.opener` and talks over a dedicated `MessageChannel`; `noopener` windows run in their own browsing context group and talk over a per-session `BroadcastChannel`. The child code is the same.
- **Pluggable transports** (`connect(transport, …)`) for workers, sockets or test doubles; `@silurus/iwpc/testing` has an in-memory pair.
- **Cancellation that works.** Aborting a call cancels the remote handler (`ctx.signal`); every call ends by response, timeout, abort or the end of the session.
- **Reload-tolerant.** The `Peer` object is the same across reloads of the other window, and a page restored from the back/forward cache reconnects.
- **A typed error hierarchy** (`IwpcTimeoutError`, `IwpcInvalidParamsError`, `IwpcConnectionLostError`, …) and a validated broadcast **bus**.
- **Framework bindings**, each its own entry point that imports only its framework: `@silurus/iwpc/react` (hooks), `/vue` (composables), `/solid` (primitives), `/svelte` (stores) and `/angular` (signal functions). All render on a server and create nothing there.
- **A verified protocol.** The state machine was model-checked in TLA+ before it was implemented ([`packages/iwpc/spec/`](./packages/iwpc/spec/README.md)).
- No runtime dependencies.

## Install

```sh
pnpm add @silurus/iwpc
# or
npm install @silurus/iwpc
```

## 30-second example

<!-- example: contract.ts -->

```ts
import { defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

// What the child offers the parent. Any Standard Schema library works.
export const childApi = defineContract({
  greet: {
    params: v.object({ name: v.string() }),
    result: v.string()
  }
});

// What the parent offers the child. No `result`: a notification.
export const parentApi = defineContract({
  log: { params: v.object({ line: v.string() }) }
});
```

<!-- example: parent.ts -->

```ts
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
```

<!-- example: child.ts -->

```ts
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
```

Contracts and validation, connection modes and custom transports, the error table, cancellation, reload behaviour, the bus, the React, Vue, Solid, Svelte and Angular bindings, testing, security notes and **migrating from 0.x** are in the **[package README](./packages/iwpc/README.md)** (the npm page).

## Repository

This repository is a pnpm workspace. There is no extra build orchestrator — every script runs through `pnpm` directly.

| Path                                         | What                                                                                                                                   |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| [`packages/iwpc`](./packages/iwpc)           | The library, `@silurus/iwpc`. `src/` layers: `wire`, `contract`, `transport`, `core` (pure state machine), `connect`, `peer`, `react`. |
| [`packages/iwpc/spec`](./packages/iwpc/spec) | The TLA+ model of the protocol and how to run it.                                                                                      |
| [`apps/web`](./apps/web)                     | The demo site, <https://iwpc.silurus.dev> (Vite multi-page, React, Tailwind), and its Playwright suite.                                |
| [`docs/DESIGN.md`](./docs/DESIGN.md)         | The design: wire format, connection protocol and rules, public API.                                                                    |

## Development

```sh
pnpm install        # install dependencies (Node 26+, pnpm 12)

pnpm dev            # run dev scripts in every package that has one
pnpm dev:web        # just the Vite demo site

pnpm build          # build the library (tsdown) and the demo site (Vite)
pnpm test           # run the test suite (Vitest); includes the README examples
pnpm typecheck      # tsc, including the *.test-d.ts type tests and the examples
pnpm check:package  # publint + are-the-types-wrong on the packed library
pnpm e2e            # Playwright: the demo site, and the library's real-browser tests

pnpm lint           # Oxlint (type-aware) + Oxfmt format check
pnpm lint:fix
pnpm format         # Oxfmt
```

Every code sample in the READMEs lives in [`packages/iwpc/examples/`](./packages/iwpc/examples), is type-checked by `pnpm typecheck`, and is compared with the README by `pnpm test`: edit the file, then copy it into the fence below its `<!-- example: … -->` marker.

### The protocol model

```sh
packages/iwpc/spec/check.sh --all             # TLC: every config passes, every mutant is caught (needs Java 11+)
pnpm --filter @silurus/iwpc test:model        # the real `step` against the model, state for state
packages/iwpc/spec/check.sh --deep            # larger bounds (slow; nightly in CI)
```

See [`packages/iwpc/spec/README.md`](./packages/iwpc/spec/README.md). Change `spec/`, `src/core/`, `src/connect/` or the effect handling in `src/peer.ts` only together with the model.

### End-to-end tests

`apps/web/e2e/` holds a [Playwright](https://playwright.dev) suite that builds the demo site, serves the build with `vite preview` and drives the real popups (counter with a validated call, dialog with cancellation, and fan-out, each in both connection modes; child reload and close; every route loaded directly) in Chromium, Firefox and WebKit. `packages/iwpc/browser/` has the library's own real-browser tests: the handshakes, the back/forward cache (Chromium restores pages from it under Playwright; Firefox and WebKit, as Playwright drives them, do not, so there the reload path is checked) and sandboxed frames.

```sh
pnpm --filter web exec playwright install --with-deps   # once: download the browsers
pnpm e2e                                                # whole suite, all browsers
pnpm --filter web exec playwright test --project=chromium
pnpm --filter web exec playwright test --ui             # Playwright UI mode
```

On failure the HTML report and traces are written to `apps/web/playwright-report` and `apps/web/test-results` (`pnpm --filter web exec playwright show-report`).

## License

MIT
