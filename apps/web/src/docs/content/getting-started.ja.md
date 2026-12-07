`@silurus/iwpc` は、ブラウザーのウィンドウ間（ポップアップ、タブ、iframe、`noopener` ウィンドウ）で使う RPC ライブラリです。プロシージャをコントラクトとして宣言し、両方のウィンドウがそれを読み込みます。呼び出しの型と検証は、このコントラクトから決まります。メッセージの形式は JSON-RPC 2.0 です。

## postMessage に足りないもの {#why}

`window.postMessage` が行うのは、メッセージを 1 通届けることだけです。呼び出して結果を受け取る用途では、残りを自分で作ることになります。

- レスポンスとリクエストを対応づける仕組みがありません。
- ペイロードは絞り込むまで `unknown` で、中身を確かめる仕組みもありません。
- 相手ウィンドウがリロードされたり閉じられたりすると、結果を待っている Promise は、resolve も reject もされないまま残ります。
- `noopener` ウィンドウには、メッセージの送り先になる `window.opener` がありません。

このライブラリは、この 4 点を引き受けます。

- レスポンスをリクエストに対応づけます。
- 受け取る側が、すべてのペイロードをスキーマで検証します。
- 呼び出しは、レスポンス、タイムアウト、abort、セッションの終了のいずれかで必ず終わります。
- `noopener` ウィンドウは `BroadcastChannel` で接続します。

リロードや競合を含む接続プロトコルの状態遷移は、正当性を形式検証済みです（TLA+ で記述し、TLC で検査）。検証の対象は、決められた上限の範囲でのプロトコルのモデルで、実装そのものではありません。詳しくは[形式検証](doc:verification)を参照してください。

## インストール {#install}

```sh
pnpm add @silurus/iwpc
```

ランタイムの依存パッケージはありません。スキーマライブラリは利用側で用意します。このドキュメントの例では `valibot` を使っていますが、`zod` や `arktype` など、[Standard Schema](https://standardschema.dev) を実装したライブラリであれば同じように使えます。フレームワークが必要になるのは、そのフレームワーク向けのエントリーポイントを使う場合だけです。いずれも省略可能な peer dependency です。

| エントリーポイント      | 内容                                                                                                                                 |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `@silurus/iwpc`         | `createIwpc`、`defineContract`、`implement`、トランスポート、エラークラス、型。フレームワークには依存しません。                      |
| `@silurus/iwpc/angular` | シグナルを返すインジェクション関数。Angular {{supported:angular}}（テスト済み: {{tested:angular}}）。[Angular](doc:angular) を参照。 |
| `@silurus/iwpc/react`   | フック。React {{supported:react}}（テスト済み: {{tested:react}}）。[React](doc:react) を参照。                                       |
| `@silurus/iwpc/solid`   | プリミティブ。Solid {{supported:solid}}（テスト済み: {{tested:solid}}）。[Solid](doc:solid) を参照。                                 |
| `@silurus/iwpc/svelte`  | ストア。Svelte {{supported:svelte}}（テスト済み: {{tested:svelte}}）。[Svelte](doc:svelte) を参照。                                  |
| `@silurus/iwpc/vue`     | コンポーザブル。Vue {{supported:vue}}（テスト済み: {{tested:vue}}）。[Vue](doc:vue) を参照。                                         |
| `@silurus/iwpc/testing` | `createMemoryTransportPair`。テスト用のインメモリのパイプです。                                                                      |

## 最初の呼び出し {#example}

コントラクトは、1 つのウィンドウが提供するプロシージャを記述したものです。両方のウィンドウが同じファイルを読み込みます。

<!-- example: contract.ts -->

親は子を開いて、呼び出します。

<!-- example: parent.ts -->

子は自分の側のプロシージャを提供し、自分を開いたウィンドウに接続します。

<!-- example: child.ts -->

## API の 3 つの要素 {#api}

- `defineContract` はプロシージャを宣言します。`result` を持つプロシージャはリクエストで、`peer.call.name(params)` が Promise を返します。`result` を持たないプロシージャは通知で、`peer.notify.name(params)` は何も返さず、応答もありません。
- `implement(contract, handlers)` は提供する側の実装です。ハンドラーはコントラクトに照らして型検査され、検証済みの params を受け取ります。
- `createIwpc(window, { serve })` がエントリーポイントで、ウィンドウごとに 1 つ作ります。親側では `open`、`attach`、`connect` が、子側では `parent` が、それぞれ `Peer` で resolve します。`Peer` は、1 つの接続を型付きで扱うためのハンドルです。

ハンドラーはインスタンスの作成時に渡すので、ピアが接続した時点で、すべてのプロシージャを呼び出せます。

## UI フレームワークとの組み合わせ {#frameworks}

コアのエントリーポイントは、どのフレームワークにも依存しません。インスタンスはウィンドウごとに 1 つです。ページの開始時、またはルートのコンポーネントで作り、それを破棄するときに `dispose()` を呼びます。このサイトのデモもこの形で作っています。各デモの iwpc の部分はフレームワークを使わない TypeScript のモジュールで、ページの UI はそれを呼び出すだけです。

[Angular](doc:angular)、[React](doc:react)、[Solid](doc:solid)、[Svelte](doc:svelte)、[Vue](doc:vue) 向けのエントリーポイントがあります。どれも同じもの（インスタンス、親との接続、ピアの状態、バス、バスのリスナー、そして[ウィンドウツリー](doc:window-tree)の子の一覧、ツリー、クローズガード）を、そのフレームワークの流儀に合わせた形で提供します。

## 次に読むページ {#next}

- [コントラクトと検証](doc:contracts): どちらの側が何を検証するか。
- [接続モード](doc:connection-modes): ポップアップ、`noopener`、iframe、カスタムトランスポート。
- [リロードと再接続](doc:reconnect): ウィンドウがいなくなったときに起こること。
