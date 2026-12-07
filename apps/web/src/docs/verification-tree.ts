import type { Text } from '@/site';

/**
 * Wording for the window tree model (`packages/iwpc/spec/tree/`). The spec's
 * README lists each property with its mutant and the counterexample TLC
 * finds; what a property says is written here in both languages, from the
 * comments in `WindowTree.tla` and the rules in `docs/DESIGN.md`. The build
 * (`vite/spec.ts`) fails when an entry is missing or names something the
 * spec no longer has. Backticks mark inline code.
 *
 * In the traces, "the root" is the top window, `a` its child and `g` the
 * child of `a`, as in the model.
 */
export const TREE_PROPERTIES: Record<string, Text> = {
  RefusalClosesNothing: {
    en: 'A close request refused by a page that is still alive closes nothing: not the window that refused, not a window above it, not one beside it.',
    ja: 'まだ生きているページが拒否したクローズ要求は、どのウィンドウも閉じません。拒否したウィンドウも、その上のウィンドウも、横のウィンドウも開いたままです。'
  },
  NoUnaskedClose: {
    en: 'A request that is not forced closes only windows that consented, or that were between two pages when their parent was asked and so could not be asked.',
    ja: '強制でないクローズ要求が閉じるのは、同意したウィンドウと、親が尋ねられた時点でページの切り替え中だったために尋ねられなかったウィンドウだけです。'
  },
  ClosingSetOnly: {
    en: 'A request closes, directly, only the target and its bound descendants. A detached child of a closing window is not closed by the request.',
    ja: 'クローズ要求が直接閉じるのは、対象のウィンドウとその bound な子孫だけです。閉じるウィンドウの detached な子は、その要求では閉じません。'
  },
  LeavesFirst: {
    en: 'A window closes for a request only after every child it told to close has closed, or after it let that child go (a release, or a session that stayed down).',
    ja: 'クローズ要求で閉じるウィンドウは、閉じるよう伝えた子がすべて閉じてから閉じます。解放した子と、セッションが切れたまま待つのをやめた子は待ちません。'
  },
  ReleaseRespected: {
    en: "A released child is never closed by its former parent: not by that page's end, not by its reload, not by a cascade from above.",
    ja: '解放された子が、元の親によって閉じられることはありません。元の親のページが終了しても、リロードされても、上位からの連鎖クローズが起きても、開いたままです。'
  },
  NoCloseWhileReachable: {
    en: "A dropped session is not a page end. A bound child closes on its own only when its parent's page ended, or when it could not reach its parent for the length of its timer.",
    ja: 'セッションの切断は、ページの終了とは扱いません。bound な子が自分から閉じるのは、親のページが終了したときか、タイマーの時間いっぱい親に到達できなかったときだけです。'
  },
  CascadeCloses: {
    en: 'When a window ends for good, every bound descendant of it eventually closes, unless that descendant was released first.',
    ja: 'ウィンドウが完全に終了すると、その bound な子孫は、先に解放されていないかぎり、いずれすべて閉じます。'
  },
  CallsSettle: {
    en: 'No call is left pending, whether or not windows close around it.',
    ja: 'ウィンドウが閉じていく途中であっても、応答待ちのまま残る呼び出しはありません。'
  },
  RequestCompletes: {
    en: 'Every close request ends: it is carried out, refused, released with its edge, or it ends with the page that asked.',
    ja: 'クローズ要求は、いずれ必ず終わります。実行されるか、拒否されるか、エッジの解放とともに終わるか、要求したページとともに終わるかのいずれかです。'
  },
  HeldReleased: {
    en: 'A window that is taking part in a close request is eventually let go, or closes.',
    ja: 'クローズ要求に参加しているウィンドウは、いずれその要求から外れるか、閉じます。'
  },
  OrphanResolves: {
    en: 'A child that waits for its parent to come back is eventually adopted again, or stops waiting: then a bound child closes and a detached one becomes a root.',
    ja: '親が戻るのを待っている子は、いずれ引き取られるか、待つのをやめます。待つのをやめたとき、bound な子は閉じ、detached な子はルートになります。'
  },
  ForcedCloseCloses: {
    en: 'A forced close ends with the window closed, unless the page that forced it ends first, the edge is released first, or the window could not be reached and gave up on its parent.',
    ja: '強制クローズは、対象のウィンドウが閉じた状態で終わります。例外は、強制したページが先に終了した場合、エッジが先に解放された場合、ウィンドウに到達できず、ウィンドウの側が親を待つのをやめた場合です。'
  },
  ReleaseReaches: {
    en: "A release by a page that lives on reaches the child, across the child's reloads and session drops, unless the child gives up on a session that stayed down or has already left the tree.",
    ja: '生き続けているページが行った解放は、子のリロードやセッションの切断をまたいで、子に届きます。例外は、子が切れたままのセッションを待つのをやめた場合と、子がすでにツリーから外れている場合です。'
  },
  EdgeConverges: {
    en: 'No edge stays half-ended. After a session drops, it comes back, or both sides let the edge go.',
    ja: 'エッジが片側だけ終わった状態で残ることはありません。セッションが切断されたあとは、セッションが戻るか、両側がそのエッジを手放します。'
  }
};

export const TREE_MUTANTS_JA: Record<string, { what: string; trace: string }> =
  {
    MutantPartialClose: {
      what: '拒否があったあとで、同意したウィンドウだけが閉じる。',
      trace:
        '要求の途中でルートのページが終了し、a が拒否する。まだ尋ねられたままの g が同意し、要求の取り消しで g が閉じる。'
    },
    MutantOpenWhileHeld: {
      what: '尋ねられている最中のウィンドウが、子を開く。',
      trace:
        'a が要求を受け取り、g を開いてから同意する。要求の確定で a が閉じ、一度も尋ねられていない g が bound のために閉じる。'
    },
    MutantCloseUnbound: {
      what: 'クローズが detached な子にも伝わる。',
      trace: 'a の強制クローズが、a の detached な子 g まで閉じる。'
    },
    MutantTopDown: {
      what: '閉じるよう伝えた子を待たずに閉じる。',
      trace: '閉じるよう伝えられた g がまだ開いているうちに、a が閉じる。'
    },
    MutantTrustGoodbye: {
      what: 'bound な子が、終了を告げられたときにしか閉じない。',
      trace:
        'ルートが閉じ、その終了の通知が失われる。bound な a が開いたまま残る。'
    },
    MutantDropCalls: {
      what: '`closed` を報告した子を、その子への呼び出しを reject せずに忘れる。',
      trace: 'a が閉じたあとも、ルートから a への呼び出しが応答待ちのまま残る。'
    },
    MutantGoneBlocks: {
      what: 'いなくなった子からの応答を待ち続ける。',
      trace: '尋ねられている最中に g が閉じ、a が永久に待つ。'
    },
    MutantKeepHeld: {
      what: '親のページが終了しても、その親からの要求への参加を続ける。',
      trace: '要求の途中でルートがリロードされ、a が要求に参加したままになる。'
    },
    MutantNoOrphanTimer: {
      what: '待っている子にタイマーがない。',
      trace:
        '（keep）ルートが閉じ、その終了の通知が失われる。a は、戻ってこないタブを待ち続ける。'
    },
    MutantForcedEndsWithPage: {
      what: '強制クローズが、対象のページの終了とともに終わる。',
      trace:
        'a を強制クローズする。クローズが届く前に a がリロードされ、引き取られる。要求は終わるが、a は開いたまま残る。'
    },
    MutantReleaseIgnored: {
      what: '子が `unlink` を読んでも bound のままでいる。',
      trace:
        'ルートが a を解放するが、a はそれを無視する。ルートのページが終了すると、a が閉じる。'
    },
    MutantReleaseCloses: {
      what: 'ページの切り替え中に解放された子の次のページが、閉じられる。',
      trace:
        'a がリロードされ、ルートが a を解放する。a の次のページは接続すると、解放を伝えられる代わりに閉じられる。'
    },
    MutantReleaseForgotten: {
      what: '子のページの切り替え中に行った解放を、忘れる。',
      trace:
        'a がリロードされ、a の次のページが接続する前にルートが a を解放する。次のページは bound な子として引き取られる。'
    },
    MutantReleaseUnsaid: {
      what: '同じページに戻ったセッションで、`unlink` を送らない。',
      trace:
        'a へのセッションが切断され、ルートが a を解放する。セッションが戻っても、a は bound のままになる。'
    },
    MutantDropIsEnd: {
      what: 'セッションの切断を、親のページの終了として扱う。',
      trace:
        'ルートが生きている間に a へのセッションが切断される。a はルートが終了したものとして閉じる。'
    },
    MutantNoGiveUp: {
      what: '切断されたセッションに、待つのをやめるためのタイマーがない。',
      trace: 'a へのセッションが切断されたまま戻らず、両側が永久に待つ。'
    }
  };
