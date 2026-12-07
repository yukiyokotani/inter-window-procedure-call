The windows an instance opens with `open()` or attaches with `attach()` are its children, and each child knows its parent. Together they form a tree. The tree decides which windows close together, lets a parent ask a child to close, and lets the child refuse. A peer from `connect()` is not part of the tree.

<!-- example: tree.ts -->

## Reading the tree {#reading}

| Member                            | What it is                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `iwpc.windowId`                   | This window's id. It is kept for the tab across reloads.                                                                                      |
| `iwpc.path`                       | The ids from the root to this window. A window that lost its parent, or whose instance was disposed, names no parent: the path is its own id. |
| `iwpc.children`                   | The connected children, each as `{ windowId, lifetime, peer }`.                                                                               |
| `iwpc.onChildrenChange(listener)` | Calls `listener` with the new list whenever `children` changes. Returns a function that unsubscribes.                                         |
| `iwpc.tree({ timeout })`          | The windows below this one. Each window is asked for its own children. The default timeout is 2 s.                                            |
| `peer.windowId`, `peer.lifetime`  | The id and the lifetime of the child behind a peer from `open()` or `attach()`. Both are `undefined` once the child has been released.        |

`tree()` resolves with a node for this window: `{ windowId, lifetime, state, children }`. `lifetime` is `'bound'`, `'detached'`, or `'root'` for a window that has no parent. `state` is `'connected'` when the window answered, `'reconnecting'` when its connection is down (it may be reloading), and `'unresponsive'` when it is connected and did not answer in time.

## Bound and detached children {#lifetimes}

Every child has a lifetime, set with the `lifetime` option of `open()` and `attach()`.

| Lifetime     | Default for | When the parent's page ends for good                           | In a close request for the parent          |
| ------------ | ----------- | -------------------------------------------------------------- | ------------------------------------------ |
| `'bound'`    | `open()`    | The child closes, and so do its own bound children.            | It is asked, and closes with the parent.   |
| `'detached'` | `attach()`  | The child stays open and becomes a root, with its own subtree. | It is not asked and stays open, as a root. |

A parent says goodbye from `pagehide`, but that message is not always delivered: WebKit loses it about one time in six to twelve. A child therefore does not depend on it. It also watches its parent's window when it has a reference to it, and on the same origin each page holds a Web Lock that the other side waits for. The browser releases the lock when the page closes, reloads or navigates, and in Chromium when it crashes.

## When the parent reloads {#parent-reload}

`onParentReload`, an option of `open()` and `attach()`, says what the parent page's reload does to a bound child.

- `'close'` is the default. The child closes, as if the parent's window had closed.
- With `'keep'` the child waits for the tab's next page. `iwpc.keptWindows` on that page lists the windows that wait, each as `{ windowId, lifetime, url }`, and `iwpc.adopt(windowId, { remote })` connects to one of them again and resolves with its peer. A child that is not adopted within `adoptTimeout` (10 s by default) stops waiting: a bound child closes, and a detached one becomes a root.

`adopt()` rejects with `IwpcHandshakeError` when the id is not in `keptWindows`, or when the window does not come back within its `adoptTimeout`.

An `iframe` ends with its parent's page and cannot be kept. `attach()` of an `iframe` with `onParentReload: 'keep'` rejects with a `TypeError`.

A child's own reload does not change its place in the tree. It reconnects as described in [Reload and reconnect](doc:reconnect#child-reload), with the same id and the same parent.

## Closing a window on request {#close-requests}

`peer.closeWindow()` closes a child and its bound descendants. It works in two steps.

1. It asks every window that would close. Each window runs its `onCloseRequest` (an option of `createIwpc`) and every guard added with `iwpc.addCloseGuard(guard)`. A guard receives `{ from, signal }`: the path of the window that asked, and a signal that aborts when the request is given up.
2. If every window agreed, they close, the windows furthest from the parent first.

A guard refuses by returning `false` or by throwing. A window that does not answer within its `closeRequestTimeout` (10 s by default, or the `timeout` passed to `closeWindow()`) has refused too. After any refusal nothing closes.

`closeWindow()` resolves with the outcome:

| Result                                     | Meaning                                                                                                   |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `{ closed: true }`                         | The window and its bound descendants are gone.                                                            |
| `{ closed: false, reason: 'refused', by }` | A window refused or did not answer in time. `by` is its path.                                             |
| `{ closed: false, reason: 'reloaded' }`    | The window loaded a new page before the request was decided. Nothing closed; you can ask again.           |
| `{ closed: false, reason: 'gone' }`        | The window ended before the request was decided, or was not connected.                                    |
| `{ closed: false, reason: 'released' }`    | The connection to the window was released with `peer.close()` before the request was decided.             |
| `{ closed: false, reason: 'unreachable' }` | The connection to the window stayed down until the parent stopped waiting. Its page may still be running. |

- `closeWindow({ force: true })` asks nobody. It closes the window whatever page it shows, also after a reload.
- `iwpc.closeWindow()` closes this window the same way. A window with a parent asks the parent to close it. A root asks its own bound descendants.
- A window that takes part in a close request cannot open windows until the request ends: its `open()` and `attach()` reject with `IwpcClosingError`.
- A child that is between two pages while its parent is asked cannot be asked. If the request goes through, it closes with its parent.
- A page that reloads or closes while it is being asked counts as having agreed.
- A window that the user opened, not a script, cannot close itself. Its instance is disposed and the window stays open.

## Releasing a child {#release}

`peer.close()` ends the connection and never closes a window. It works on either side: on the parent's peer for the child, or on the child's peer for its parent. The child leaves the tree and becomes a root, together with its own subtree. Nobody is asked, and nothing its former parent does closes it afterwards. A close request for that child that was still open resolves with `reason: 'released'`.

`iwpc.dispose()` releases every connection of the instance in the same way while the page is alive. This is different from the page ending: when a page closes or reloads, its bound children close.

## Window identity {#identity}

A window keeps its id and its parent across the pages it shows: a reload, a navigation in the same tab, a return from the back/forward cache, a reload after a crash. A page takes them over only when it is that window's next page.

Where Web Locks exist, a page whose window is still shown by another live page is a copy. A duplicated tab, a popup that copied its opener's `sessionStorage`, and a cloned `iframe` element each get a new id and no parent. The original keeps both.

## Limits {#limits}

- Without Web Locks (an insecure context), a tab that is duplicated while the original shows a page without iwpc may share the original's id. The [design document](https://github.com/yukiyokotani/inter-window-procedure-call/blob/main/docs/DESIGN.md) lists every case and its limit under "Window identity".
- Between two origins, in a frame whose storage is partitioned, and without Web Locks, the lock cannot be used. A `noopener` child then notices that its parent ended through the goodbye and the heartbeat (the `heartbeat` option) only.
- `dispose()` ends the instance at once and cannot wait. A child that is between two pages or cannot be reached at that moment is not told about the release. It stops waiting after its `adoptTimeout`, as if its parent had ended, and a bound child then closes.
- A child whose next page never calls `parent()` counts as gone when the `adoptTimeout` runs out.
- A frame cannot be kept across its parent's reload.
- Adopting a child needs the child to find the new page. A popup whose `opener` the browser has cut cannot be adopted. WebKit cuts it when the popup navigates to another site.

## What is checked {#checked}

The rules of this page, from the cascade to the close request and the release, are a TLA+ model of their own, checked with TLC on every pull request. See [Formal verification](doc:verification#tree). Window identity and the ways a page's end is noticed are not in the model. Unit tests and tests in Chromium, Firefox and WebKit cover them.
