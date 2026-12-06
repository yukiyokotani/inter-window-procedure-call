2 つのウィンドウをつなぐ方法は 3 つあります。どの方法でも、子側のコードは同じです。

<!-- example: modes.ts -->

| モード                 | 親側の呼び出し                                   | 子側の呼び出し                                  | 備考                                                                                                                                                  |
| ---------------------- | ------------------------------------------------ | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| ウィンドウ（既定）     | `iwpc.open(url, …)` または `iwpc.attach(win, …)` | `iwpc.parent(…)`                                | ハンドシェイクは `window.postMessage` で行い、その後のセッションは専用の `MessagePort` を使います。オリジンを指定すれば、クロスオリジンでも使えます。 |
| `noopener`             | `iwpc.open(url, { noopener: true, … })`          | `iwpc.parent(…)`                                | どちらのウィンドウも相手への参照を持たないので、`BroadcastChannel` 上で相手を見つけます。同一オリジンのみです。                                       |
| カスタムトランスポート | `iwpc.connect(transport, { role: 'parent', … })` | `iwpc.connect(transport, { role: 'child', … })` | 1 つのトランスポートが 1 つのセッションを運びます。トランスポートが閉じると、ピアも閉じます。                                                         |

ハンドシェイクを始めるのは、常に子です。ページの準備ができた時点を知っているのは子だけだからです。`iwpc.parent()` は、URL に `noopener` 用のチャンネルが指定されていればそれを、なければ `window.opener` を、それもなければ `window.parent` を使います。

## ウィンドウモード {#window}

1. 親が `window.open(url)` を呼びます。すでに持っているウィンドウや iframe に attach することもできます。
2. 子ページが読み込まれ、インスタンスを作成して `iwpc.parent()` を呼びます。
3. 子が、opener または親フレームに `postMessage` で `$/connect` を送ります。
4. 親は、自分が開いた（または attach した）ウィンドウから、許可したオリジンで届いた場合にだけ、これを受理します。
5. 親が応答し、新しい `MessageChannel` の片方の端を子に転送します。
6. 両方のピアが接続済みになります。以後のメッセージは、すべてこのポートを通ります。

`open()` は `window.open` を同期的に呼び出します。ユーザーの操作（クリックなど）の中で呼んでください。そうしないとブラウザーがポップアップをブロックし、Promise は `IwpcHandshakeError` で reject されます。

同じ `createIwpc` インスタンスに、閉じていないピアがすでにあるウィンドウを `open()` や `attach()` に渡すと、`IwpcHandshakeError` で reject されます。1 つのウィンドウにピアが 2 つあると、両方が子に応答してしまうためです。

## noopener モード {#noopener}

`noopener` で開いたウィンドウは別の browsing context group に属し、多くの場合はイベントループも別になります。そのため、片方のウィンドウで重い処理をしても、もう片方は止まりません。その代わり、ウィンドウへの参照は得られません。

親は、1 回限りの接続 id を子の URL に入れます（`__iwpc` パラメーター）。両側は、その id から名前を決めた `BroadcastChannel` を開いてハンドシェイクを行い、受理された接続ごとに専用のセッション用チャンネルを使います。このモードは同一オリジン限定です。1 つの接続 id で同時に接続できるタブは 1 つだけで、利用者が子のタブを複製した場合、複製側の `parent()` は `IwpcHandshakeError` で reject されます。また、同一オリジンのほかのスクリプトからは通信を隠せません。[セキュリティ上の注意](doc:security#noopener)を参照してください。

ウィンドウへの参照がないので、親は子が閉じたことを直接は検知できません。子からの終了通知（`pagehide` で送信）、有効にした場合のハートビート、または呼び出しのタイムアウトによって知ることになります。

## iframe {#iframes}

`iwpc.attach(frame.contentWindow, { remote, origin })` で、iframe 内のページに接続します。クロスオリジンのフレームでは、フレーム側の正確なオリジンを渡します。フレーム内のページは、親のオリジンを指定して `iwpc.parent({ remote, origin })` を呼びます。

### sandbox 付きの iframe {#sandboxed}

`sandbox` 属性があり `allow-same-origin` がないフレームは、opaque オリジンになります。フレーム内のどのページでも `event.origin` は `'null'` になり、`postMessage` は `targetOrigin: '*'` でしか届きません。つまりオリジンではページを識別できないため、このモードは明示的に有効にする必要があります。

- 親は `attach(frame.contentWindow, { remote, sandboxed: true })` を呼びます。`$/connect` は、そのフレームのウィンドウから、オリジン `'null'` で届いたものだけを受理します。
- 親が応じるのは、フレーム内で最初に接続したページだけです。フレームが別のページに遷移しても、そのページは無視されます。最初のページがいなくなると、ピアは閉じます（理由は `bye`）。
- フレームの中では、`parent({ remote, origin: 'https://your-parent.example' })` のように親のオリジンを指定する必要があります。

このモードが信頼の対象にしているのは、フレームの中身です。詳しくは[セキュリティ上の注意](doc:security#sandboxed)にあります。

## カスタムトランスポート {#custom}

`iwpc.connect(transport, { remote, role })` を使うと、任意の通信路の上で同じプロトコルを動かせます。`MessagePort` には、付属の `messagePortTransport(port)` を使います。それ以外（WebSocket、Worker、テスト用の代替実装など）では、`Transport` インターフェース（`send`、`onMessage`、`onClose`、`close`、`closed`）を実装します。

カスタムトランスポート上のピアが持つセッションは 1 つだけです。再接続はできず、トランスポートが閉じるとピアも閉じます。

## 接続に失敗したとき {#failures}

`open`、`attach`、`connect`、`parent` は、接続が完了した時点で `Peer` で resolve します。次の場合は reject します。

| エラー               | 条件                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `IwpcHandshakeError` | `handshakeTimeout`（既定は 10 秒）以内に接続できなかった、ポップアップがブロックされた、または接続前にウィンドウが閉じた。 |
| `IwpcAbortError`     | 呼び出しに渡した `signal` が abort された。                                                                                |
| `IwpcDisposedError`  | インスタンスの `dispose()` が呼ばれた。                                                                                    |
