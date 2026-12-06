Every call takes a `timeout` and an `AbortSignal`. The handler on the other side receives a signal of its own in `ctx.signal`.

<!-- example: cancellation.ts -->

## Aborting a call {#abort}

Aborting does two things. The call rejects locally with `IwpcAbortError`, and a `$/cancel` message is sent, so `ctx.signal` fires in the handler running in the other window and the handler can stop its work.

The cancelled request is answered once, with error `-32001`, as soon as it is cancelled. The caller has already rejected and ignores that answer. Whatever the handler returns or throws afterwards is dropped.

A call that times out does the same: it rejects with `IwpcTimeoutError` and sends `$/cancel`, so a handler the caller gave up on does not run on until the session ends.

In 0.2, aborting or timing out only abandoned the local promise and the remote handler kept running.

## The handler's signal {#signal}

`ctx.signal` aborts in two cases:

- The caller gave up on the call: it aborted it, or its `timeout` elapsed.
- The session ended: the caller reloaded, closed, or the connection was lost. The handler can release what it holds.

For a notification handler there is no caller waiting, so the signal aborts only when the session ends. A handler's signal aborts at most once.

`ctx.peer` is the connection the call arrived on. A window that serves several peers can compare it with the `Peer` objects it holds to tell callers apart.

## Every call ends {#settle}

A call ends through one of four things, whichever comes first: its response, its `timeout`, its `signal`, or the end of the session. It settles once. A call whose result an asynchronous schema is still validating is pending too, and the same four things end it.

If the other window disappears without a trace, for example a crashed tab in `noopener` mode, nothing announces it. The call then ends at its timeout. The default is 30 s; set `timeout` on `createIwpc` for all calls of a window, or per call.

To notice a dead connection before a call times out, turn on the heartbeat with `heartbeat: { interval, timeout }` on a connection. A ping goes out every `interval`, and the session ends when no answer has arrived for `timeout`, so `timeout` must be longer than `interval`. Pending calls then reject with `IwpcConnectionLostError`.

The heartbeat may run on one side only. The side whose heartbeat ends the session tells the other side, and the two reconnect once both run again. A window that was only slow, in a long task for example, is therefore connected again and not closed. A custom transport (`connect()`) cannot reconnect, so there a heartbeat that gives up closes the peer; choose a `timeout` that a busy page still meets.

Late timers alone do not end a healthy session. In a background tab the timers are throttled, and a ping and the timeout can fire back to back. The timeout therefore takes effect only once the last ping has gone unanswered for `timeout - interval`, and a page that wakes up late first reads the answers that arrived in the meantime.
