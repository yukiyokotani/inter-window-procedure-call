A bus is for telling every window of an app that something happened, without a connection to each one. It is a validated, fire-and-forget broadcast over a named `BroadcastChannel`, same origin only.

A contract for a bus holds notifications only.

<!-- example: bus.ts -->

## Behaviour {#behaviour}

- Every same-origin window that opens a bus with the same name receives the notifications.
- A bus does not receive its own emits, and neither do other buses of the same name from the same `Iwpc`. Every `iwpc.bus(name, …)` of one instance shares one channel, so two components of one window that each open the bus do not hear each other, only other windows. Each has its own contract and listeners, and the channel closes when the last of them closes.
- Receivers validate. A notification that does not match the receiver's contract is dropped and reported to `onProtocolError`.
- There is no answer and no delivery confirmation. No ordering is promised across senders.
- After `bus.close()` nothing more is dispatched to its listeners.
- `iwpc.bus()` throws `IwpcDisposedError` once the instance has been disposed.

Every same-origin script can open the same channel name. Do not send anything on a bus that other same-origin scripts must not see.

## Bus or peers {#or-peers}

To reach only the windows you opened, loop over their peers instead:

```text
for (const child of children) child.notify.increment();
```

The “Notify every child” demo does this. A notification to a peer that is not connected at that moment is dropped.

## What is checked {#checked}

The bus is not part of the protocol model, because it keeps no protocol state. The behaviour listed above is checked by a test on the real implementation. The test goes through every order in which three emits, a close, and the deliveries and validations they cause can happen, validations that are still running when the bus closes included. In every order, a bus does not receive its own emits, and nothing reaches a listener after `bus.close()`. See [Formal verification](doc:verification#not-proven).
