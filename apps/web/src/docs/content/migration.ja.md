0.3 は 0.2 を書き直したもので、破壊的変更を含みます。考え方は同じですが、ワイヤーフォーマット、API、保証する内容が変わっており、後方互換性はありません。

| 0.2                                                                                                | 0.3                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `new IwpcWindow(window, options)` と `initialize()`                                                | `createIwpc(window, options)`。作成した時点で使えます。`initialize()` も `ready` もありません。接続は `open()` または `parent()` で行います。                                                                                                                                                |
| `useIwpcWindow(options)`                                                                           | `@silurus/iwpc/react` の `useIwpc(options)`。                                                                                                                                                                                                                                                |
| `useIwpcReady(iwpc)`（`'pending'`、`'ready'`、`'failed'`）                                         | `usePeerState(peer)`（`'connecting'`、`'connected'`、`'reconnecting'`、`'closed'`）、または `useParent(…).state`。                                                                                                                                                                           |
| `iwpc.register(id, handler)`、`unregister(id)`                                                     | インスタンス作成時の `serve: implement(contract, handlers)`。ハンドラーには型が付き、検証も行われます。あとから登録するものはありません。                                                                                                                                                    |
| `iwpc.open(url, { width, height, top, left })`                                                     | `iwpc.open(url, { remote, width, height, features })`。`Peer<typeof remote>` で resolve します。                                                                                                                                                                                             |
| `agent.invoke(id, args, { timeout, signal })`                                                      | `peer.call.method(params, { timeout, signal })`。コントラクトから型が付きます。応答の不要な送信は `peer.notify.method(params)`。                                                                                                                                                             |
| `iwpc.parentIwpcWindow`                                                                            | `await iwpc.parent({ remote })`、または `useParent`。                                                                                                                                                                                                                                        |
| `transport: 'broadcastChannel'`                                                                    | `open(url, { noopener: true })`。子側にオプションは不要です。`'postMessage'` は既定のウィンドウモードにあたり、セッションは専用の `MessagePort` で行うようになりました。                                                                                                                     |
| `channelName`                                                                                      | `noopener` 用チャンネルの接頭辞は `open(url, { channel })`、バスは `iwpc.bus(name, contract)` に渡す名前。                                                                                                                                                                                   |
| `iwpc.broadcast(id, args)`                                                                         | 同一オリジンの任意のウィンドウ宛てなら `iwpc.bus(name, contract).emit.method(params)`、開いたウィンドウ宛てならピアに対するループ。                                                                                                                                                          |
| `iwpc.dispose()`、`iwpc.close()`                                                                   | `iwpc.dispose()` はすべてのピアとバスを閉じ、`peer.close()` は 1 つの接続を閉じます。どちらもウィンドウは閉じません。このウィンドウを閉じるには `iwpc.closeWindow()`、子を閉じるには `peer.closeWindow()` を使います。[ウィンドウツリー](doc:window-tree#close-requests)を参照してください。 |
| 開いたウィンドウは、開いた側のページが閉じてもリロードされても残った                               | `open()` で開いた子は既定で bound になり、親のページが閉じるかリロードされると閉じます。0.2 と同じ動作にするには `lifetime: 'detached'` を、リロードをまたいで残すには `onParentReload: 'keep'` を指定します。[ウィンドウツリー](doc:window-tree#lifetimes)を参照してください。              |
| `debug: true`                                                                                      | `createIwpc` の `onProtocolError` が、破棄したメッセージを報告します。詳細ログはありません。                                                                                                                                                                                                 |
| `IwpcProcedureNotFoundError`                                                                       | `IwpcMethodNotFoundError`。                                                                                                                                                                                                                                                                  |
| `IwpcTimeoutError`、`IwpcAbortError`、`IwpcRemoteError`、`IwpcDisposedError`、`IwpcHandshakeError` | 同じ名前です。追加: `IwpcConnectionLostError`、`IwpcInvalidParamsError`、`IwpcInvalidResultError`、`IwpcTransportError`、`IwpcProtocolError`、`IwpcClosingError`。                                                                                                                           |
| `IwpcWindowAgent`、ウィンドウ id、`windowId`、`nanoid`                                             | `IwpcWindowAgent` と `nanoid` は廃止しました。ハンドルは `Peer` です。ウィンドウの id は `iwpc.windowId`、子の id は `peer.windowId` で、どちらも[ウィンドウツリー](doc:window-tree#reading)の一部です。                                                                                     |
| 検証されない型引数 `invoke<TArgs, TReturn>`                                                        | Standard Schema のスキーマを持つコントラクト。受け取る側が検証します。                                                                                                                                                                                                                       |
| `AbortSignal` は手元の Promise を放棄するだけ                                                      | abort すると、相手側のハンドラーもキャンセルされます（`ctx.signal`）。                                                                                                                                                                                                                       |
| `postMessage` での子のリロード: 親からの呼び出しがタイムアウトした                                 | 同じ `Peer` が再接続します。実行中の呼び出しは `IwpcConnectionLostError` で reject されます。                                                                                                                                                                                                |

## プロシージャの移行例 {#procedure}

0.2 では、プロシージャを id で登録し、どこでも検査されない型引数を付けて呼び出していました。

```text
// 0.2
iwpc.register<{ name: string }, string>('GREET', ({ name }) => `hello ${name}`);
const message = await agent.invoke<{ name: string }, string>('GREET', { name });
```

0.3 では、これが 3 つの部分になります。

1. 共有するコントラクトの項目: `greet: { params: v.object({ name: v.string() }), result: v.string() }`
2. 提供する側のハンドラー: `implement(childApi, { greet: ({ name }) => … })`
3. 呼び出し: `await child.call.greet({ name })`

3 つをそろえた例は[はじめに](doc:getting-started#example)にあります。
