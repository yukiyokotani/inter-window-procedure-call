# Changelog

## 1.0.0

A ground-up rewrite. The concept is unchanged (type-safe RPC between browser
windows); the API, the wire format and the guarantees are new, and there is
**no backward compatibility with 0.x**. See "Migrating from 0.x" in the README.

### Added

- Contracts: `defineContract` / `implement`, with schemas from any
  [Standard Schema](https://standardschema.dev) library (zod, valibot,
  ArkType). The receiver validates params, the caller validates results.
- `createIwpc(window, { serve })` with `open`, `attach`, `connect`, `parent`
  and `bus`. Peers are typed from the other window's contract
  (`peer.call.x()`, `peer.notify.x()`).
- JSON-RPC 2.0 on the wire.
- Two connection modes behind one API: a window handshake ending in a dedicated
  `MessageChannel` (default), and `noopener` windows over a per-session
  `BroadcastChannel`. Custom transports through `connect(transport, …)`.
- Aborting a call cancels the remote handler (`$/cancel`, `ctx.signal`).
- Reload tolerance: the same `Peer` object reconnects to a reloaded window.
  Calls pending at the reload reject with `IwpcConnectionLostError`.
- Optional `$/ping` heartbeat, `handshakeTimeout`, `onProtocolError`.
- Errors: `IwpcConnectionLostError`, `IwpcInvalidParamsError`,
  `IwpcInvalidResultError`, `IwpcMethodNotFoundError`, `IwpcTransportError`,
  `IwpcProtocolError` (and the 0.x classes `IwpcTimeoutError`,
  `IwpcAbortError`, `IwpcRemoteError`, `IwpcDisposedError`,
  `IwpcHandshakeError`).
- `@silurus/iwpc/react`: `useIwpc`, `useParent`, `usePeerState`, `useBus`,
  `useBusListener` (React 18 and 19, StrictMode and SSR safe).
- `@silurus/iwpc/testing`: `createMemoryTransportPair`.
- The connection and call lifecycles are specified in TLA+ and model-checked;
  the implementation's state machine is tested against the model state for
  state.

### Removed

- `IwpcWindow`, `IwpcWindowAgent`, `useIwpcWindow`, `useIwpcReady`,
  `register` / `invoke` / `broadcast`, window ids, the `postMessage` /
  `broadcastChannel` `transport` option, `debug`, and the `nanoid`
  dependency. `IwpcProcedureNotFoundError` is now `IwpcMethodNotFoundError`.

## 0.2.0 and earlier

The 0.x line (`new IwpcWindow(window)`, `register` / `invoke`). See the git
history.
