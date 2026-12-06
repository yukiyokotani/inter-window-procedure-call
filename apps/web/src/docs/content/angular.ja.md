`@silurus/iwpc/angular` には、インジェクションコンテキストで呼ぶ 5 つの関数があります。扱う対象は、ほかのフレームワーク向けエントリーポイントと同じ 5 つ（インスタンス、親との接続、ピアの状態、バス、バスのリスナー）です。`@angular/core` はこのパッケージの省略可能な peer dependency なので、追加でインストールするものはありません。

入力には、値とシグナルのどちらも渡せます。出力はシグナルです。これらの関数は、`inject()` が使える場所で呼んでください。コンポーネント、ディレクティブ、サービスのフィールド初期化子かコンストラクター、または `runInInjectionContext` の中です。それぞれ、そのコンテキストの `DestroyRef` とともに終了します。

- 対応: Angular {{supported:angular}}（peer dependency の範囲は `{{range:angular}}`）。
- テスト済み: Angular {{tested:angular}}（パッケージのテストがインストールするバージョン）。

## 関数 {#api}

| 関数                                       | 戻り値                                                                                                                                         |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `injectIwpc(options?)`                     | そのウィンドウの `Iwpc` を持つシグナル。呼び出した時点とサーバー上では `null`、次のレンダリング後はインスタンスで、破棄時に dispose されます。 |
| `injectParent(iwpc, { remote, … })`        | `{ peer, state, error }`。それぞれシグナルです。`state` は、ピアができる前は `'connecting'`、接続に失敗した場合は `'closed'` です。            |
| `injectPeerState(peer)`                    | ピアの状態を持つシグナル。ピアがない間は `undefined` です。                                                                                    |
| `injectBus(iwpc, name, contract)`          | インスタンスがある間は `Bus`、それ以外は `null` を持つシグナル。`name` にはシグナルも渡せます。                                                |
| `injectBusListener(bus, method, listener)` | コンテキストが破棄されるまで、バスの通知 1 つを購読します。                                                                                    |

## インスタンスと破棄 {#instance}

<!-- example: angular.ts -->

- `injectIwpc` は `afterNextRender` でインスタンスを作成し、コンテキストの破棄時に dispose します。
- ルートで提供されるサービスの中で呼ぶと、インスタンスはアプリケーション全体で 1 つになり、アプリケーションの破棄時に dispose されます。

## 親との接続 {#parent}

上の例の `injectParent` は、`iwpc()` がインスタンスになった時点で、opener、親フレーム、または `noopener` 用のチャンネルに接続します。

- オプションは接続時に読まれます。リアクティブではありません。
- コンテキストの破棄時に接続を閉じることはありません。接続は `Iwpc` に属しています。
- `injectParent` と `injectPeerState` は computed なので、変更検知を待たずにピアの状態に追従します。

## ピアの状態 {#peer-state}

親側はイベントハンドラーの中でウィンドウを開くので、ピアをシグナルに保持します。

<!-- example: angular-parent.ts -->

## バス {#bus}

上の例では、`injectBus` でバスを開き、`injectBusListener` で通知を受け取っています。`injectBus` はエフェクトの中でバスを開くので、そのシグナルが `iwpc` と `name` の変化に追従するのは、次の変更検知のあとです。バスそのものについては[バス](doc:bus)を参照してください。

## サーバー上での挙動 {#server}

`afterNextRender` はサーバー上では実行されないので、サーバー上ではインスタンスを作成しません。`injectIwpc` のシグナルは `null` です。`host` オプションを明示した場合も同じです。

## テストの範囲 {#versions}

- パッケージのテストは、zoneless、JIT コンパイラーを使い、サーバーレンダリングを含めて実行しています。
- パッケージのテストに含まれないもの: Angular 20 と 21、zone.js を使うアプリケーション、ハイドレーション（`provideClientHydration`）、事前（AOT）コンパイルしたアプリケーション。

## 制限 {#limits}

- このエントリーポイントには、デコレーターもテンプレートもありません。`@angular/core` だけを import する通常の ESM で、Angular コンパイラーではビルドしておらず、Angular Package Format でも公開していません。
- `serve` のハンドラーやバスのリスナーは、メッセージイベントから実行されます。その中ではシグナルに書き込んでください。zone.js を使いシグナルを使わない場合、変更検知が走るかどうかは zone.js がそのイベントをパッチしているかどうかに依存し、これはテストに含まれていません。
- オプションは、1 回だけ読まれる通常のオブジェクトです。`injectIwpc` はインスタンスの作成時に、`injectParent` は接続時に読みます。
