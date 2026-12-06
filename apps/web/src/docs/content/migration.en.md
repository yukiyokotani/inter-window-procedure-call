0.3 is a rewrite of 0.2 with breaking changes. The idea is the same; the wire format, the API and the guarantees changed, and there is no backward compatibility.

| 0.2                                                                                                | 0.3                                                                                                                                                    |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `new IwpcWindow(window, options)` and `initialize()`                                               | `createIwpc(window, options)`. It is ready to use: no `initialize()`, no `ready`. Connecting is `open()` or `parent()`.                                |
| `useIwpcWindow(options)`                                                                           | `useIwpc(options)` from `@silurus/iwpc/react`.                                                                                                         |
| `useIwpcReady(iwpc)` (`'pending'`, `'ready'`, `'failed'`)                                          | `usePeerState(peer)` (`'connecting'`, `'connected'`, `'reconnecting'`, `'closed'`), or `useParent(…).state`.                                           |
| `iwpc.register(id, handler)`, `unregister(id)`                                                     | `serve: implement(contract, handlers)` when you create the instance. Handlers are typed and validated, and nothing is registered later.                |
| `iwpc.open(url, { width, height, top, left })`                                                     | `iwpc.open(url, { remote, width, height, features })`. Resolves with a `Peer<typeof remote>`.                                                          |
| `agent.invoke(id, args, { timeout, signal })`                                                      | `peer.call.method(params, { timeout, signal })`, typed from the contract. Fire-and-forget: `peer.notify.method(params)`.                               |
| `iwpc.parentIwpcWindow`                                                                            | `await iwpc.parent({ remote })`, or `useParent`.                                                                                                       |
| `transport: 'broadcastChannel'`                                                                    | `open(url, { noopener: true })`. The child side needs no option. `'postMessage'` is the default window mode and now ends in a dedicated `MessagePort`. |
| `channelName`                                                                                      | `open(url, { channel })` for the `noopener` channel prefix, and the name passed to `iwpc.bus(name, contract)`.                                         |
| `iwpc.broadcast(id, args)`                                                                         | `iwpc.bus(name, contract).emit.method(params)` for any same-origin window, or a loop over your peers.                                                  |
| `iwpc.dispose()`, `iwpc.close()`                                                                   | `iwpc.dispose()` closes all peers and buses; `peer.close()` closes one connection. Calling `window.close()` is up to you.                              |
| `debug: true`                                                                                      | `onProtocolError` on `createIwpc` reports dropped messages. There is no verbose log.                                                                   |
| `IwpcProcedureNotFoundError`                                                                       | `IwpcMethodNotFoundError`.                                                                                                                             |
| `IwpcTimeoutError`, `IwpcAbortError`, `IwpcRemoteError`, `IwpcDisposedError`, `IwpcHandshakeError` | Same names. New: `IwpcConnectionLostError`, `IwpcInvalidParamsError`, `IwpcInvalidResultError`, `IwpcTransportError`, `IwpcProtocolError`.             |
| `IwpcWindowAgent`, window ids, `windowId`, `nanoid`                                                | Gone. A `Peer` is the handle, and ids are internal.                                                                                                    |
| Unvalidated `invoke<TArgs, TReturn>` type parameters                                               | A contract with Standard Schema schemas, validated by the receiver.                                                                                    |
| `AbortSignal` abandoned the local promise only                                                     | Aborting also cancels the remote handler (`ctx.signal`).                                                                                               |
| Child reload over `postMessage`: calls from the parent timed out                                   | The same `Peer` reconnects. Calls in flight reject with `IwpcConnectionLostError`.                                                                     |

## Migrating one procedure {#procedure}

In 0.2 a procedure was registered by id and invoked with type parameters that nothing checked:

```text
// 0.2
iwpc.register<{ name: string }, string>('GREET', ({ name }) => `hello ${name}`);
const message = await agent.invoke<{ name: string }, string>('GREET', { name });
```

In 0.3 this becomes three pieces:

1. An entry in a shared contract: `greet: { params: v.object({ name: v.string() }), result: v.string() }`.
2. The handler on the serving side: `implement(childApi, { greet: ({ name }) => … })`.
3. The call: `await child.call.greet({ name })`.

[Getting started](doc:getting-started#example) shows the three pieces in full.
