このライブラリが生成するエラーは、すべて `IwpcError` を継承しています。相手ウィンドウから届いたエラーは、JSON-RPC のエラーオブジェクトから組み立て直したものです。何が起きたかはクラスでわかり、相手側のスタックトレースは含まれません。

| クラス                    | 発生する条件                                                                                                                                                                     | フィールド                             |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `IwpcTimeoutError`        | レスポンスが届く前に、呼び出しの `timeout`（既定は 30 秒）が経過した。                                                                                                           | `method`、`timeout`                    |
| `IwpcAbortError`          | 呼び出し（または `open()`）の `signal` が abort された。相手側のハンドラーには `$/cancel` で伝わっています。                                                                     | `method`、`cause`（シグナルの reason） |
| `IwpcConnectionLostError` | 応答の前にセッションが終了した（相手ウィンドウのリロード、クローズ、終了通知）。または、呼び出した時点でピアが接続されていなかった。呼び出しがキューに積まれることはありません。 |                                        |
| `IwpcDisposedError`       | ピア、または `createIwpc` のインスタンスが閉じられた。                                                                                                                           |                                        |
| `IwpcHandshakeError`      | 接続を確立できなかった（タイムアウト、ポップアップのブロック、接続前のウィンドウのクローズ）。                                                                                   |                                        |
| `IwpcMethodNotFoundError` | 相手ウィンドウが、そのメソッドを提供していない。                                                                                                                                 | `method`                               |
| `IwpcInvalidParamsError`  | 相手ウィンドウのスキーマが params を拒否した。                                                                                                                                   | `method`、`issues`                     |
| `IwpcInvalidResultError`  | 結果が、コントラクトの `result` スキーマに合わなかった。                                                                                                                         | `method`、`issues`                     |
| `IwpcRemoteError`         | 相手側のハンドラーが例外を投げた（`-32000`）。または、相手ウィンドウがその他のエラーコードで応答した。                                                                           | `code`、`data`、`remoteName`           |
| `IwpcTransportError`      | リクエストを送信できなかった（ペイロードを structured clone できない、またはトランスポートが閉じている）。セッションは維持されます。                                             |                                        |
| `IwpcProtocolError`       | throw されません。破棄したメッセージ（形式が不正、想定外、params が不正な通知）について `onProtocolError` に報告されます。                                                       | `reason`、`detail`                     |

## エラーの扱い方 {#handling}

<!-- example: errors.ts -->

## ウィンドウの境界を越えるもの {#remote}

ハンドラーが投げたエラーは、`IwpcRemoteError` として呼び出し側に届きます。伝わるのは、元のエラーの `name`（`remoteName` として）と `message` だけです。エラーメッセージに秘密の情報を入れないでください。

ピアから形式の不正なメッセージが届いても、利用側のコードに例外が飛ぶことはありません。メッセージは破棄され、`createIwpc` に渡した `onProtocolError` に報告されます。
