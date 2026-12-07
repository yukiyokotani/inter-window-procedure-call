/**
 * Japanese wording for the properties and configurations of the protocol
 * model. The English wording is read from `packages/iwpc/spec/` at build time
 * (`vite/spec.ts`); the build fails when an entry is missing here or names
 * something the spec no longer has, so this file cannot silently go stale.
 * Backticks mark inline code.
 */

export const PROPERTIES_JA: Record<
  string,
  { says: string; harm: string; mutant: string }
> = {
  SettleOnce: {
    says: 'どの呼び出しも、結果かエラーが返るのは 1 回までです。',
    harm: 'reject された Promise があとから resolve される、または結果が 2 回返る。呼び出し側は、タイムアウトのエラーを受け取ったあとで、遅れて届いた結果を処理してしまいます。',
    mutant:
      '`MutantNoPendingGuard`: すでにタイムアウトした呼び出しに、あとから届いたレスポンスが結果として渡る。'
  },
  NoStaleDelivery: {
    says: '呼び出しに結果として渡るレスポンスは、必ずその呼び出し自身のリクエストに対するものです。',
    harm: '呼び出し側が別の呼び出しの結果を受け取る。リロード前のページのデータが、現在のページのものとして渡されます。',
    mutant:
      '`MutantSharedChannel` + `MutantNoEpochInIds`: 1 ページ目の応答が、同じ id を持つ 2 ページ目の呼び出しの結果になる。'
  },
  EventualSettle: {
    says: '応答待ちの呼び出しには、いずれ必ず結果かエラーが返ります。',
    harm: '相手ウィンドウが何も告げずに消えると、`await peer.call.x()` が永久に戻りません。',
    mutant: '`MutantNoTimeout`: タイマーがない状態で、子ページが消える。'
  },
  ClosedIsQuiet: {
    says: '閉じたピアには、応答待ちの呼び出しも、実行中のハンドラーも、トランスポートも、動いているタイマーもなく、何も送信しません。',
    harm: '破棄したピアがタイマーや Promise を残し、すでに次の状態へ進んだウィンドウに送信し続けます。',
    mutant:
      '`MutantDisposeKeepsWork`: dispose しても、呼び出しが応答待ちのまま残る。'
  },
  SessionIsolation: {
    says: '実行中のハンドラーと応答待ちの呼び出しは、すべてそのピアの現在のセッションに属します。',
    harm: 'リロード前のページ宛てのリクエストが、リロード後のページで実行される（またはその逆）。セッションが変わったと通知したあとのことで、以後の abort も届きません。',
    mutant:
      '`MutantSharedChannel`: リロード後の子が、親がリロード前のページ宛てに送ったリクエストを実行する。'
  },
  SingleTransport: {
    says: '親が、1 つの子に対して開いたトランスポートを同時に 2 つ持つことはありません。',
    harm: '1 つのピアに生きたセッションが 2 つでき、メッセージが両者に分かれ、重複やリークが起こります。',
    mutant:
      '`MutantKeepOldLink`: 遅れて届いた `$/connect` が 2 つ目のポートを開く。'
  },
  HandshakeConverges: {
    says: '最終的には、両側が同じトランスポートで接続した状態が続くか、片方が閉じてもう片方も接続済みではなくなるか、子ページがなくなるかのいずれかになります。',
    harm: '両側とも `connected` なのに、メッセージが一切届かない状態がいつまでも続きます。または、すでに閉じた相手に対して、片方だけが `connected` のままになります。',
    mutant:
      '`MutantNoHeal`（`$/bye` が 1 通失われた場合）: 2 ページ目が接続したあとで、親が 1 ページ目の遅れた `$/connect` を受理する。2 ページ目はそれを知る手段がない。`MutantNoReady`: 親が `$/ready` を待たず、`$/connect` を受理した時点で接続済みになる。'
  },
  CancelIsSafe: {
    says: 'ハンドラーのシグナルが abort されるのは 1 回までで、abort された呼び出しにあとから結果やエラーが返ることはありません。',
    harm: 'abort リスナーが 2 回実行される（後始末やロールバックの二重実行）。キャンセルした呼び出しがあとで resolve されます。',
    mutant:
      '`MutantAbortTwice`: `$/cancel` のあと、dispose が同じハンドラーをもう一度 abort する。'
  },
  AnswerOnce: {
    says: '呼び出された側が 1 つのリクエストに返すレスポンスは、1 つまでです。',
    harm: '1 つの id にレスポンスが 2 つ返る。JSON-RPC に違反し、iwpc 以外の実装のピアは 2 回処理するかもしれません。',
    mutant:
      '`MutantCancelReplies`: `$/cancel` に `-32001` を返したうえで、ハンドラーの結果も返す。'
  },
  RunOnce: {
    says: '呼び出された側は、同じリクエストが 2 回届いても、ハンドラーを 1 回しか実行しません。',
    harm: '重複して届いたリクエストが副作用（決済やデータの挿入など）を 2 回起こし、応答も 2 回返ります。',
    mutant:
      '`MutantNoRequestMemory`: 呼び出された側が、ハンドラーの実行中にしか重複した id を捨てない。'
  },
  SuspendIsQuiet: {
    says: 'back/forward cache に入っているページはセッションを持ちません。応答待ちの呼び出しも、実行中のハンドラーも、トランスポートもありません。',
    harm: '復元されたページが、相手側がすでに打ち切ったセッションを再開する。呼び出しは戻らず、ハンドラーは閉じたポートへ応答し、相手側はそれを知りません。',
    mutant:
      '`MutantFreezeKeepsSession`: `persisted` 付きの `pagehide` / `pageshow` で何もしない。'
  },
  PinnedToFirstPage: {
    says: 'ピン留めされた親は、最初に受理した子ページにしか応じません。',
    harm: 'sandbox 付きのフレームが自分で別の文書へ遷移すると（ウィジェット内のリンクなど）、その文書が親のデータとプロシージャごとセッションを引き継ぎます。',
    mutant:
      '`MutantNoPin`: ピン留めされた親が、どの子ページからの `$/connect` も受理する。'
  },
  GiveUpReachesHandler: {
    says: '呼び出し側がタイムアウトか abort で呼び出しを打ち切ると、相手側のそのハンドラーはいずれ abort されます。例外は、その `$/cancel` が失われた場合と、相手側のページがなくなったか凍結されている場合だけです。',
    harm: 'タイムアウトのたびに再試行する呼び出し側がいると、相手側には終わらないハンドラーが積み上がり、セッションが終わるまでメモリ、タイマー、処理を抱え続けます。',
    mutant: '`MutantTimeoutNoCancel`: タイムアウト時に `$/cancel` を送らない。'
  },
  IdSpaces: {
    says: '子ページの呼び出しが、そのページの `$/connect` の試行と同じ id を持つことはありません。',
    harm: '`iwpc.connect`（トランスポートが 1 本）で、子が呼び出しへの応答を `$/connect` の結果として受け取る。呼び出しと ping が 1 回おきにタイムアウトします。',
    mutant:
      '`MutantSharedIdSpace`: `$/connect` の id を、呼び出しの id と同じ形式の `<epoch>:<attempt>` にする。'
  }
};

export const CONFIGS_JA: Record<string, string> = {
  'Iwpc.cfg':
    'ハンドシェイクの競合（リロード、再送、古い $/connect や重複した $/connect、回復）。親からの呼び出し 1 回。',
  'IwpcChildCalls.cfg':
    'Iwpc.cfg と同じ条件で、親からの呼び出しの代わりに、子ページごとに呼び出し 1 回。各試行の送信は 1 回。1 試行あたり 2 回送信する場合は deep/IwpcDeepChildCalls.cfg。',
  'IwpcCalls.cfg':
    '双方向の同時呼び出し。$/connect の試行は 1 ページにつき 1 回、送信も 1 回。',
  'IwpcHeartbeat.cfg':
    'ハートビートあり（切れたリンクや消えた相手に気づく）。親からの呼び出し 1 回。',
  'IwpcHeartbeatParent.cfg':
    'ハートビートは親側だけ。親のタイムアウトで子も追従しなければならない。親からの呼び出し 1 回。',
  'IwpcHeartbeatChild.cfg':
    'ハートビートは子側だけ。子ページは 1 つで、呼び出し 1 回。子のリロードを加えた場合は deep/IwpcDeepHeartbeatChildOnly.cfg、両側で有効にした場合は deep/IwpcDeepHeartbeatChild.cfg。',
  'IwpcFaults.cfg':
    'セッションのメッセージが 1 通、消失または重複する。親からの呼び出し 1 回。各試行の送信は 1 回。1 試行あたり 2 回送信する場合は deep/IwpcDeepFaults.cfg。',
  'IwpcCombined.cfg':
    '複数の機能の組み合わせ。凍結、メッセージ 1 通の消失または重複（`$/connect` の結果も含む）、両側のハートビート。親からの呼び出し 1 回。',
  'IwpcFaultsChild.cfg':
    'セッションのメッセージが 1 通、消失または重複する。子ページごとに呼び出し 1 回。',
  'IwpcParentReload.cfg':
    '親ページがリロードされ、新しいページが同じ子ウィンドウに接続し直す。親からの呼び出し 1 回。',
  'IwpcParentReloadHeartbeat.cfg':
    'ハートビートありでの親のリロード。セッションを失った子が、新しい親ページに再接続する。',
  'IwpcBfcache.cfg':
    'back/forward cache。どちらかのページが凍結され、復元される（合計 2 回）。親からの呼び出し 1 回。',
  'IwpcBfcacheChild.cfg':
    'back/forward cache。どちらかのページが凍結され、復元される（合計 2 回）。子からの呼び出し 1 回。',
  'IwpcPinned.cfg':
    'ピン留めされた親（sandbox 付き iframe）。子がリロードや凍結をしても、最初のページにしか応じない。',
  'deep/IwpcDeepBfcache.cfg': '凍結 2 回と、双方向の呼び出し。',
  'deep/IwpcDeepCalls.cfg':
    '親からの同時呼び出し 2 つと子からの呼び出し 1 つ、障害 1 回、子ページは 1 つ。',
  'deep/IwpcDeepChildCalls.cfg':
    '親からの呼び出しの代わりに、子ページごとに呼び出し 1 回（R20 の追加で通常の構成には大きくなりすぎた IwpcChildCalls.cfg。状態数は約 90 万）。',
  'deep/IwpcDeepFaults.cfg':
    'セッションのメッセージが 1 通、消失または重複する。親からの呼び出し 1 回（R20 と LoseResult の追加で通常の構成には大きくなりすぎた IwpcFaults.cfg。状態数は約 140 万）。',
  'deep/IwpcDeepHeartbeatChildOnly.cfg':
    'ハートビートは子側だけ。子ページごとに呼び出し 1 回（R20 の追加で通常の構成には大きくなりすぎた IwpcHeartbeatChild.cfg。状態数は約 120 万）。',
  'deep/IwpcDeepEpochs.cfg':
    '子ページの読み込み 3 回、試行 2 回、親からの呼び出し 1 回。',
  'deep/IwpcDeepHeartbeatChild.cfg':
    'ハートビートは両側。子ページごとに呼び出し 1 回（R19 の追加で通常の構成には大きくなりすぎた IwpcHeartbeatChild.cfg。状態数は約 140 万）。',
  'deep/IwpcDeepParentReload.cfg':
    '親のリロードに、双方向の呼び出しと、1 試行あたり 2 回の送信を組み合わせる。',
  'deep/IwpcDeepParentReloadFaults.cfg':
    '親のリロードに、セッションのメッセージ 1 通の消失または重複を組み合わせる（最後の $/bye が失われた場合は、仕様のルール R7 で回復する）。',
  // The window tree model. The root is the top window, a its child, g the
  // child of a, b a second child of the root.
  'tree/TreeClose.cfg':
    'リロード時の方針は close。a と g は bound。ルートはリロードされるか閉じる。a へのクローズ要求 1 回（尋ねる場合と強制の両方）。ルートから a への呼び出しあり。',
  'tree/TreeKeep.cfg':
    'リロード時の方針は keep。bound な子は、親のタブが戻るのを待って引き取られるか、引き取られずに閉じる。',
  'tree/TreeSiblings.cfg':
    'ルートの子が 2 つ（a は bound、b は detached）と、bound な孫が 1 つ。a へのクローズ要求が b に影響しないことを確かめる。',
  'tree/TreeUnbound.cfg':
    'g は a に対して detached。a へのクローズ要求（尋ねる場合と強制の両方）は a だけを閉じ、g は a より長く残る。',
  'tree/TreeChildReload.cfg':
    'クローズ要求の途中で a がリロードされる。g と a の結び付き、a のルートへの再接続を確かめる。',
  'tree/TreeKeepChildReload.cfg':
    'TreeChildReload.cfg と同じ条件で、リロード時の方針を keep にしたもの。',
  'tree/TreeTwoRequests.cfg':
    '2 つのクローズ要求（ルートから a へ、a から g へ）が重なる。リロードなし。',
  'tree/TreeRelease.cfg':
    '解放。a のエッジをどちらかの側が終わらせる（peer.close()）。a はルートになり、g は a に bound のまま残る。ルートのリロードまたはクローズ、a へのクローズ要求（尋ねる場合と強制の両方）、a への呼び出しが、解放と行き違う。',
  'tree/TreeReleaseReload.cfg':
    '子のリロードをまたぐ解放。a のページが動いている間、またはページの切り替え中に、ルートが a を解放する。a の次のページは解放を伝えられ、子には戻らない。a へのクローズ要求（尋ねる場合と強制の両方）と a への呼び出しが行き違う。',
  'tree/TreeReleaseLeaf.cfg':
    '親の a がクローズを尋ねられている間に、g のエッジをどちらかの側が解放する。g の拒否が送信中のこともある。尋ねる要求のみで、呼び出しなし。',
  'tree/TreeDrops.cfg':
    'bound なエッジでのセッションの切断。セッションが同じページ同士に戻るか、どちらかの側が待つのをやめる。a に尋ねる要求が切断と行き違う。a への呼び出しを加えたものは deep/TreeDeepDrops.cfg。',
  'tree/TreeDropsForced.cfg':
    'bound なエッジでのセッションの切断が、a の強制クローズと行き違う。',
  'tree/TreeDropsUnbound.cfg':
    'detached なエッジでのセッションの切断。a が待つのをやめてルートになるか、セッションが戻る。a の強制クローズが行き違う。a への呼び出しを加えたものは deep/TreeDeepDropsUnbound.cfg。',
  'tree/TreeDropsKeep.cfg':
    'リロード時の方針が keep のときのセッションの切断。セッションが戻るか、ルートがリロードされて次のページが子を引き取るか、どちらかの側が待つのをやめる。a に尋ねる要求が行き違う。上限を大きくしたものは deep/TreeDeepDropsKeep.cfg。',
  'tree/TreeReleaseDrops.cfg':
    'セッションの切断と行き違う解放。unlink が失われ、セッションが戻ったときに送り直されるか、どちらかの側が待つのをやめる。',
  'tree/deep/TreeDeepReloads.cfg':
    'ルートまたは a のリロード 2 回。リロード時の方針は keep。クローズ要求 1 回（尋ねる場合と強制の両方）。a と g への呼び出しあり。',
  'tree/deep/TreeDeepRequests.cfg':
    '重なり合う 2 つのクローズ要求（ルートから a へ、a から g へ）に、ルートのリロード 1 回を組み合わせる。リロード時の方針は keep。',
  'tree/deep/TreeDeepDrops.cfg':
    'bound なエッジでのセッションの切断に、a に尋ねる要求と a への呼び出しが行き違う。',
  'tree/deep/TreeDeepDropsUnbound.cfg':
    'detached なエッジでのセッションの切断に、a の強制クローズと a への呼び出しが行き違う。',
  'tree/deep/TreeDeepDropsKeep.cfg':
    'リロード時の方針が keep のときのセッションの切断に、a へのクローズ要求（尋ねる場合と強制の両方）と a への呼び出しが行き違う。'
};
