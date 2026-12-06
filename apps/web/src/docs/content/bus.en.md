A bus is for telling every window of an app that something happened, without a connection to each one. It is a validated, fire-and-forget broadcast over a named `BroadcastChannel`, same origin only.

A contract for a bus holds notifications only.

<!-- example: bus.ts -->

## Behaviour {#behaviour}

- Every same-origin window that opens a bus with the same name receives the notifications.
- A bus does not receive its own emits.
- Receivers validate. A notification that does not match the receiver's contract is dropped and reported to `onProtocolError`.
- There is no answer and no delivery confirmation. No ordering is promised across senders.
- After `bus.close()` nothing more is dispatched to its listeners.

Every same-origin script can open the same channel name. Do not send anything on a bus that other same-origin scripts must not see.

## Bus or peers {#or-peers}

To reach only the windows you opened, loop over their peers instead:

```text
for (const child of children) child.notify.increment();
```

The fan-out demo does this. A notification to a peer that is not connected at that moment is dropped.

## What is checked {#checked}

The bus is not part of the protocol model, because it keeps no protocol state. Its behaviour is checked by a test on the real implementation that goes through every interleaving of three emits, a close, and the deliveries and validations they cause. See [Formal verification](doc:verification#not-proven).
