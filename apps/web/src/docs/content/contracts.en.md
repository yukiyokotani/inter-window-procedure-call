A contract is an object of procedures. Each procedure may have a `params` schema and a `result` schema. Schemas from different libraries can be mixed in one contract.

<!-- example: schemas.ts -->

## Who validates {#who-validates}

The receiver validates. The sender does not.

- The window that receives a request validates `params` before the handler runs. The handler gets the schema's output type, with defaults and transforms applied.
- The window that made the call validates `result` when the response arrives, and the promise resolves with the schema's output type. The window that ran the handler does not validate the return value before sending it.
- The sender passes the schema's input type and sends it as is. A peer that sends wrong data, by mistake or on purpose, is stopped by the receiver's own check.

## When validation fails {#failures}

| Case                             | What happens                                                                                                                                                      |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request with invalid params      | The callee answers with JSON-RPC error `-32602`. The call rejects with `IwpcInvalidParamsError`; its `issues` are the schema's messages and paths, as plain data. |
| Invalid result                   | The call rejects with `IwpcInvalidResultError`.                                                                                                                   |
| Notification with invalid params | It is dropped and reported to `onProtocolError`. There is no caller to tell.                                                                                      |

Schemas may validate asynchronously. A schema that throws counts as a failed validation.

## Rules for procedures {#rules}

- `params` must accept an object or an array (JSON-RPC by-name or by-position). A schema whose input is `any`, `unknown`, a function, or an object that is neither a record nor an array (a `Date`, a `Map`, a `Set`, a typed array) is a compile error. At run time, a call, a notification or a bus emit whose params are not an object or an array throws a `TypeError` before anything is sent; a call rejects with it. A procedure without input omits `params` and is called with no argument.
- A method name is a string. These names are rejected: the empty string, a name that starts with `$/` (the prefix is reserved for the protocol's own messages), `__proto__`, `then` (it would make `peer.call` a thenable, so `await peer.call` would send a request), `toString`, `valueOf` and `toJSON` (JavaScript calls them on its own, so `String(peer.call)` or `JSON.stringify(peer.call)` would send a request), and a name that reads as a number.
- A name that breaks these rules is a compile error where the types can see it, and a `TypeError` from `defineContract` or `bus()` otherwise.
- A handler that returns nothing answers with `null`. A `void` result schema reads it back as `undefined`, so such calls also work over a transport that encodes JSON.
- A contract for a [bus](doc:bus) holds notifications only.
- Only `defineContract` makes a contract; a hand-written object is a compile error. From JavaScript, or through a cast, the same checks run again at run time: `open`, `attach`, `connect` and `parent` reject with a `TypeError` for a `remote` that is not a valid contract, before any window opens or message is sent. `bus()` and `createIwpc()` throw one for an invalid bus contract or `serve`.

## How values travel {#structured-clone}

Values are sent by [structured clone](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Structured_clone_algorithm), not as JSON text.

- `Map`, `Set`, `Date`, typed arrays and `ArrayBuffer` arrive as the same type.
- Class instances arrive as plain objects.
- Functions and DOM nodes cannot be sent. The call rejects with `IwpcTransportError` and the session stays up.
