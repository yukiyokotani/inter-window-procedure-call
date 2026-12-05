Every error the library produces extends `IwpcError`. An error that comes from the other window is rebuilt from the JSON-RPC error object: the class says what happened, and no remote stack trace is included.

| Class                     | Raised when                                                                                                                                                            | Fields                                  |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `IwpcTimeoutError`        | The call's `timeout` (default 30 s) elapsed before a response.                                                                                                         | `method`, `timeout`                     |
| `IwpcAbortError`          | The `signal` of the call, or of `open()`, aborted. The remote handler was told with `$/cancel`.                                                                        | `method`, `cause` (the signal's reason) |
| `IwpcConnectionLostError` | The session ended before the answer (the other window reloaded, closed or said goodbye), or the peer was not connected when the call was made. Calls are never queued. |                                         |
| `IwpcDisposedError`       | The peer or the `createIwpc` instance was closed.                                                                                                                      |                                         |
| `IwpcHandshakeError`      | The connection could not be established: timeout, popup blocked, or the window closed first.                                                                           |                                         |
| `IwpcMethodNotFoundError` | The other window does not serve that method.                                                                                                                           | `method`                                |
| `IwpcInvalidParamsError`  | The other window's schema rejected the params.                                                                                                                         | `method`, `issues`                      |
| `IwpcInvalidResultError`  | The result did not match the contract's `result` schema.                                                                                                               | `method`, `issues`                      |
| `IwpcRemoteError`         | The remote handler threw (`-32000`), or the other window answered with another error code.                                                                             | `code`, `data`, `remoteName`            |
| `IwpcTransportError`      | The request could not be sent: the payload cannot be structured-cloned, or the transport is closed. The session stays up.                                              |                                         |
| `IwpcProtocolError`       | Not thrown. Reported to `onProtocolError` for a message that was dropped: malformed, unexpected, or a notification with invalid params.                                | `reason`, `detail`                      |

## Handling them {#handling}

<!-- example: errors.ts -->

## What crosses the boundary {#remote}

An error thrown by a handler reaches the caller as `IwpcRemoteError` with the original error's `name` (as `remoteName`) and `message`. Nothing else of the error is sent. Do not put secrets in error messages.

A malformed message from a peer never throws into your code. It is dropped and reported to `onProtocolError`, which you pass to `createIwpc`.
