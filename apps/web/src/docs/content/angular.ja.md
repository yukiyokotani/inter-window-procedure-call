`@silurus/iwpc/angular` には、インジェクションコンテキストで呼ぶ 8 つの関数があります。扱う対象は、ほかのフレームワーク向けエントリーポイントと同じです。インスタンス、親との接続、ピアの状態、バス、バスのリスナーに加えて、ウィンドウツリーの子の一覧、ツリー、クローズガードを扱います。`@angular/core` はこのパッケージの省略可能な peer dependency なので、追加でインストールするものはありません。

入力には、値とシグナルのどちらも渡せます。出力はシグナルです。これらの関数は、`inject()` が使える場所で呼んでください。コンポーネント、ディレクティブ、サービスのフィールド初期化子かコンストラクター、または `runInInjectionContext` の中です。それぞれ、そのコンテキストの `DestroyRef` とともに終了します。

## 関数 {#api}

| 関数                                                        | 戻り値                                                                                                                                                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `injectIwpc(options?)`                                      | そのウィンドウの `Iwpc` を持つシグナル。呼び出した時点とサーバー上では `null`、次のレンダリング後はインスタンスで、破棄時に dispose されます。                                                                                       |
| `injectParent(iwpc, { remote, … })`                         | `{ peer, state, error }`。それぞれシグナルです。`state` は、ピアができる前は `'connecting'`、接続に失敗した場合は `'closed'` です。親ページがいなくなると、接続し直します。                                                          |
| `injectPeerState(peer)`                                     | ピアの状態を持つシグナル。ピアがない間は `undefined` です。                                                                                                                                                                          |
| `injectBus(iwpc, name, contract)`                           | インスタンスがある間は `Bus`、それ以外は `null` を持つシグナル。`name` にはシグナルも渡せます。                                                                                                                                      |
| `injectBusListener(bus, method, listener)`                  | コンテキストが破棄されるまで、バスの通知 1 つを購読します。                                                                                                                                                                          |
| `injectChildren(iwpc)`                                      | このウィンドウの接続済みの子の一覧のシグナル。インスタンスがない間は `[]` です。                                                                                                                                                     |
| `injectWindowTree(iwpc, { interval?, timeout?, onError? })` | `iwpc.tree()` の結果のシグナル。最初の応答までは `undefined` です。子の一覧が変わったときと、`interval` を指定した場合はその間隔（ミリ秒）ごとに、問い合わせ直します。オプションにはシグナルを渡せて、変わると最初からやり直します。 |
| `injectCloseGuard(iwpc, guard)`                             | コンテキストが生きている間、クローズガードを追加します。`guard` は最初に 1 回だけ受け取り、要求のたびに呼ぶので、その時点のシグナルの値を読めます。                                                                                  |

## インスタンスと破棄 {#instance}

<!-- example: angular.ts -->

- `injectIwpc` は `afterNextRender` でインスタンスを作成し、コンテキストの破棄時に dispose します。
- ルートで提供されるサービスの中で呼ぶと、インスタンスはアプリケーション全体で 1 つになり、アプリケーションの破棄時に dispose されます。

## 親との接続 {#parent}

上の例の `injectParent` は、`iwpc()` がインスタンスになった時点で、opener、親フレーム、または `noopener` 用のチャンネルに接続します。

- オプションは接続時に読まれます。リアクティブではありません。
- コンテキストの破棄時に接続を閉じることはありません。接続は `Iwpc` に属しています。
- `injectParent` と `injectPeerState` は computed なので、変更検知を待たずにピアの状態に追従します。
- このページ自身のクローズや dispose 以外の理由で親のピアが閉じると、接続し直します。新しい親ページがウィンドウを attach するまで、`peer` は `null`、`state` は `'connecting'` です。`handshakeTimeout` 以内に応答がなければ、`state` は `'closed'` になって `error` が入り、それ以上は試行しません。[リロードと再接続](doc:reconnect#parent-reload)を参照してください。

## ピアの状態 {#peer-state}

親側はイベントハンドラーの中でウィンドウを開くので、ピアをシグナルに保持します。

<!-- example: angular-parent.ts -->

## バス {#bus}

上の例では、`injectBus` でバスを開き、`injectBusListener` で通知を受け取っています。`injectBus` はエフェクトの中でバスを開くので、そのシグナルが `iwpc` と `name` の変化に追従するのは、次の変更検知のあとです。バスそのものについては[バス](doc:bus)を参照してください。

インスタンスが dispose されたあとは、バスの関数は例外を投げずに `null` を返します。バスをエフェクトの中で開くので、そこで投げた例外は誰も捕捉できないためです。

## ウィンドウツリー {#tree}

`injectChildren`、`injectWindowTree`、`injectCloseGuard` は、このエントリーポイントのうちウィンドウツリーを扱う部分です。ツリーの仕組みとクローズ要求の流れは、[ウィンドウツリー](doc:window-tree)を参照してください。

- `injectWindowTree` は問い合わせを 1 つずつ行います。購読するものがなくなると、値は `undefined` に戻ります。
- reject された `tree()` は `onError` に報告します。
- `interval` と `timeout` には正の値を指定します。それ以外の値では `RangeError` を投げます。

## サーバー上での挙動 {#server}

`afterNextRender` はサーバー上では実行されないので、サーバー上ではインスタンスを作成しません。`injectIwpc` のシグナルは `null` です。`host` オプションを明示した場合も同じです。 このエントリーポイントの関数はすべて、`PLATFORM_ID` が `'browser'` でなければ何もしません。そのため、別の id を持つ独自のプラットフォームでは、`null` または `'connecting'` のままになります。

## 対応バージョンとテスト {#versions}

- 対応: Angular {{supported:angular}}（peer dependency の範囲は `{{range:angular}}`）。
- テスト済み: Angular {{tested:angular}}（パッケージのテストがインストールするバージョン）。
- パッケージのテストは、zoneless、JIT コンパイラーを使い、サーバーレンダリングを含めて実行しています。
- パッケージのテストに含まれないもの: Angular 20 と 21、zone.js を使うアプリケーション、ハイドレーション（`provideClientHydration`）、事前（AOT）コンパイルしたアプリケーション。

## 制限 {#limits}

- このエントリーポイントには、デコレーターもテンプレートもありません。`@angular/core` だけを import する通常の ESM で、Angular コンパイラーではビルドしておらず、Angular Package Format でも公開していません。
- `serve` のハンドラーやバスのリスナーは、メッセージイベントから実行されます。その中ではシグナルに書き込んでください。zone.js を使いシグナルを使わない場合、変更検知が走るかどうかは zone.js がそのイベントをパッチしているかどうかに依存し、これはテストに含まれていません。
- オプションは、1 回だけ読まれる通常のオブジェクトです。`injectIwpc` はインスタンスの作成時に、`injectParent` は接続時に読みます。
