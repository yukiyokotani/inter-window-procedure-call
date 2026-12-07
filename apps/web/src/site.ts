/**
 * The site's routes and languages, as plain data. Shared by the build
 * (`vite/routes.ts` generates one HTML document per route and language from
 * it) and by the pages (navigation, the docs sidebar, the language switch), so
 * it must not touch `document` or `window`.
 *
 * URL scheme: English is served at the route's own path (`/docs/errors/`),
 * Japanese at the same path below `/ja/` (`/ja/docs/errors/`).
 */

export const LANGS = ['en', 'ja'] as const;
export type Lang = (typeof LANGS)[number];
export type Text = Record<Lang, string>;

export const SITE_NAME = 'IWPC';
export const REPO_URL =
  'https://github.com/yukiyokotani/inter-window-procedure-call';
/** A file or folder of the repository on its default branch. */
export const repoUrl = (path: string) =>
  `${REPO_URL}/${/\.\w+$/.test(path) ? 'blob' : 'tree'}/main/${path}`;

/** The URL path of `path` (an English path such as `/docs/`) in `lang`. */
export function localize(path: string, lang: Lang): string {
  return lang === 'en' ? path : `/${lang}${path}`;
}

/** The language of a URL path and the English path it corresponds to. */
export function parsePath(pathname: string): { lang: Lang; path: string } {
  for (const lang of LANGS) {
    if (lang !== 'en' && pathname.startsWith(`/${lang}/`)) {
      return { lang, path: pathname.slice(lang.length + 1) };
    }
  }
  return { lang: 'en', path: pathname };
}

export type DocGroup = 'guide' | 'frameworks' | 'protocol';

export type DocPage = {
  /** Folder below `/docs/`; empty for the first page. */
  slug: string;
  group: DocGroup;
  title: Text;
  /** One sentence: the page's lead paragraph and its meta description. */
  description: Text;
};

export const DOC_GROUPS: Record<DocGroup, Text> = {
  guide: { en: 'Guide', ja: 'ガイド' },
  // In alphabetical order: none of them is the default.
  frameworks: { en: 'Frameworks', ja: 'フレームワーク' },
  protocol: { en: 'Protocol', ja: 'プロトコル' }
};

export const DOCS: readonly DocPage[] = [
  {
    slug: '',
    group: 'guide',
    title: { en: 'Getting started', ja: 'はじめに' },
    description: {
      en: 'Install the package, write one contract, and call a child window from its parent.',
      ja: 'パッケージをインストールし、コントラクトを 1 つ書いて、親ウィンドウから子ウィンドウを呼び出すまでの手順です。'
    }
  },
  {
    slug: 'contracts',
    group: 'guide',
    title: { en: 'Contracts and validation', ja: 'コントラクトと検証' },
    description: {
      en: 'How a contract is declared, which side validates what, and how values travel between windows.',
      ja: 'コントラクトの書き方、どちらの側が何を検証するか、値がウィンドウ間をどう渡るかを説明します。'
    }
  },
  {
    slug: 'connection-modes',
    group: 'guide',
    title: { en: 'Connection modes', ja: '接続モード' },
    description: {
      en: 'Popups, noopener windows, iframes (sandboxed ones included) and custom transports, and how the handshake works in each.',
      ja: 'ポップアップ、noopener ウィンドウ、iframe（sandbox 付きを含む）、カスタムトランスポートの各モードと、ハンドシェイクの流れを説明します。'
    }
  },
  {
    slug: 'errors',
    group: 'guide',
    title: { en: 'Errors', ja: 'エラー' },
    description: {
      en: 'The error classes, when each one is raised, and the fields they carry.',
      ja: 'エラークラスの一覧と、それぞれが発生する条件、持っているフィールドです。'
    }
  },
  {
    slug: 'cancellation',
    group: 'guide',
    title: {
      en: 'Cancellation and timeouts',
      ja: 'キャンセルとタイムアウト'
    },
    description: {
      en: 'Per-call timeouts, AbortSignal, and what the handler in the other window sees when a call is cancelled.',
      ja: '呼び出しごとのタイムアウトと AbortSignal、キャンセルされたときに相手ウィンドウのハンドラーから何が見えるかを説明します。'
    }
  },
  {
    slug: 'reconnect',
    group: 'guide',
    title: { en: 'Reload and reconnect', ja: 'リロードと再接続' },
    description: {
      en: 'What happens to a peer and its pending calls when a window reloads, closes, or enters the back/forward cache.',
      ja: 'ウィンドウがリロードされたとき、閉じられたとき、back/forward cache に入ったときに、ピアと応答待ちの呼び出しがどうなるかを説明します。'
    }
  },
  {
    slug: 'window-tree',
    group: 'guide',
    title: { en: 'The window tree', ja: 'ウィンドウツリー' },
    description: {
      en: 'Which windows close together: bound and detached children, close requests that a window can refuse, and what a parent reload does to its children.',
      ja: 'どのウィンドウが一緒に閉じるかを決める仕組みです。bound な子と detached な子、ウィンドウが拒否できるクローズ要求、親のリロードが子に与える影響を説明します。'
    }
  },
  {
    slug: 'bus',
    group: 'guide',
    title: { en: 'The bus', ja: 'バス' },
    description: {
      en: 'A validated, fire-and-forget broadcast to every same-origin window, without a connection per window.',
      ja: 'ウィンドウごとの接続を張らずに、同一オリジンのすべてのウィンドウへ検証付きの通知を送る仕組みです。'
    }
  },
  {
    slug: 'testing',
    group: 'guide',
    title: { en: 'Testing', ja: 'テスト' },
    description: {
      en: 'Testing handlers and contracts over an in-memory transport, without opening a window.',
      ja: 'ウィンドウを開かずに、インメモリのトランスポートでハンドラーとコントラクトをテストする方法です。'
    }
  },
  {
    slug: 'security',
    group: 'guide',
    title: { en: 'Security notes', ja: 'セキュリティ上の注意' },
    description: {
      en: 'Origin checks, sandboxed iframes, what noopener mode does not protect, and what handlers may trust.',
      ja: 'オリジンの確認、sandbox 付き iframe、noopener モードで守られないもの、ハンドラーが信頼してよい範囲をまとめます。'
    }
  },
  {
    slug: 'migration',
    group: 'guide',
    title: { en: 'Migrating from 0.2', ja: '0.2 からの移行' },
    description: {
      en: '0.3 is a rewrite of 0.2 with breaking changes. This table maps each 0.2 API to its 0.3 counterpart.',
      ja: '0.3 は 0.2 を書き直したもので、破壊的変更を含みます。0.2 の API が 0.3 の何に対応するかを表にまとめます。'
    }
  },
  {
    slug: 'angular',
    group: 'frameworks',
    title: { en: 'Angular', ja: 'Angular' },
    description: {
      en: 'Injection functions that return signals, from @silurus/iwpc/angular: the instance, the parent connection, peer state and the bus.',
      ja: '@silurus/iwpc/angular の、シグナルを返すインジェクション関数です。インスタンス、親との接続、ピアの状態、バスを扱います。'
    }
  },
  {
    slug: 'react',
    group: 'frameworks',
    title: { en: 'React', ja: 'React' },
    description: {
      en: 'Hooks from @silurus/iwpc/react: the instance, the parent connection, peer state and the bus.',
      ja: '@silurus/iwpc/react のフックです。インスタンス、親との接続、ピアの状態、バスを扱います。'
    }
  },
  {
    slug: 'solid',
    group: 'frameworks',
    title: { en: 'Solid', ja: 'Solid' },
    description: {
      en: 'Primitives from @silurus/iwpc/solid: the instance, the parent connection, peer state and the bus.',
      ja: '@silurus/iwpc/solid のプリミティブです。インスタンス、親との接続、ピアの状態、バスを扱います。'
    }
  },
  {
    slug: 'svelte',
    group: 'frameworks',
    title: { en: 'Svelte', ja: 'Svelte' },
    description: {
      en: 'Stores from @silurus/iwpc/svelte: the instance, the parent connection, peer state and the bus.',
      ja: '@silurus/iwpc/svelte のストアです。インスタンス、親との接続、ピアの状態、バスを扱います。'
    }
  },
  {
    slug: 'vue',
    group: 'frameworks',
    title: { en: 'Vue', ja: 'Vue' },
    description: {
      en: 'Composables from @silurus/iwpc/vue: the instance, the parent connection, peer state and the bus.',
      ja: '@silurus/iwpc/vue のコンポーザブルです。インスタンス、親との接続、ピアの状態、バスを扱います。'
    }
  },
  {
    slug: 'verification',
    group: 'protocol',
    title: { en: 'Formal verification', ja: '形式検証' },
    description: {
      en: 'The state transitions of the connection protocol are formally verified for correctness: the protocol is specified in TLA+ and checked with TLC. This page lists what is modelled, which properties are checked and at what sizes, and what the check does not prove.',
      ja: '接続プロトコルは、状態遷移の正当性を形式検証済みです（TLA+ で記述し、TLC で検査）。モデル化の範囲、検査している性質とその規模、そしてこの検査では証明していないことをまとめます。'
    }
  }
];

export const docPath = (slug: string) =>
  slug === '' ? '/docs/' : `/docs/${slug}/`;

export type Route = {
  /** English URL path, with a trailing slash. */
  path: string;
  /** The page module, relative to `src/pages/`. */
  entry: string;
  title: Text;
  description: Text;
};

const HOME: Route = {
  path: '/',
  entry: 'index.tsx',
  title: {
    en: `${SITE_NAME}: Inter-Window Procedure Call`,
    ja: `${SITE_NAME}: Inter-Window Procedure Call`
  },
  description: {
    en: 'Typed function calls between browser windows: one shared contract validated on receipt, JSON-RPC 2.0 messages, and a connection protocol whose state transitions are formally verified for correctness (specified in TLA+, checked with TLC).',
    ja: 'ブラウザーのウィンドウ間で使う、型付きの関数呼び出しライブラリです。コントラクトを共有して受信時に検証し、メッセージは JSON-RPC 2.0 です。接続プロトコルは、状態遷移の正当性を形式検証済みです（TLA+ で記述し、TLC で検査）。'
  }
};

const DEMOS = [
  {
    id: 'counter',
    title: { en: 'Counter sync', ja: 'カウンターの同期' },
    description: {
      en: 'Demo: two windows increment each other with notifications, and a validated call the child can reject.',
      ja: 'デモ: 2 つのウィンドウが通知で互いのカウンターを増やします。子が拒否できる検証付きの呼び出しもあります。'
    }
  },
  {
    id: 'dialog',
    title: { en: 'Async return values', ja: '非同期の戻り値' },
    description: {
      en: 'Demo: a child window used as a remote dialog whose typed result the parent awaits, with cancellation.',
      ja: 'デモ: 子ウィンドウをリモートのダイアログとして開き、型付きの結果を親が await します。キャンセルも試せます。'
    }
  },
  {
    id: 'fanout',
    title: { en: 'Notify every child', ja: 'すべての子への通知' },
    description: {
      en: 'Demo: one parent notifies every child window it opened.',
      ja: 'デモ: 親が、自分の開いたすべての子ウィンドウへ通知を送ります。'
    }
  }
] as const;

const SESSIONS = [
  { id: 'postmessage', name: 'MessagePort' },
  { id: 'broadcast', name: 'BroadcastChannel' }
] as const;

const DEMO_ROUTES: Route[] = DEMOS.flatMap((demo) =>
  SESSIONS.flatMap((session) => {
    const title = (role: Text): Text => ({
      en: `${demo.title.en} (${session.name}, ${role.en}) | ${SITE_NAME}`,
      ja: `${demo.title.ja}（${session.name}、${role.ja}） | ${SITE_NAME}`
    });
    return [
      {
        path: `/${demo.id}/${session.id}/`,
        entry: `${demo.id}-${session.id}.tsx`,
        title: title({ en: 'parent', ja: '親' }),
        description: demo.description
      },
      {
        path: `/${demo.id}/${session.id}/child/`,
        entry: `${demo.id}-${session.id}-child.tsx`,
        title: title({ en: 'child', ja: '子' }),
        description: demo.description
      }
    ];
  })
);

const DOC_ROUTES: Route[] = DOCS.map((doc) => ({
  path: docPath(doc.slug),
  entry: `docs/${doc.slug === '' ? 'getting-started' : doc.slug}.tsx`,
  title: {
    en: `${doc.title.en} | ${SITE_NAME}`,
    ja: `${doc.title.ja} | ${SITE_NAME}`
  },
  description: doc.description
}));

export const ROUTES: readonly Route[] = [HOME, ...DEMO_ROUTES, ...DOC_ROUTES];
