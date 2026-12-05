import { ArrowRight, Megaphone, MessagesSquare, Repeat } from 'lucide-react';

import { CodeBlock } from '@/components/code-block';
import { SpecFacts } from '@/components/docs/spec-facts';
import { PageBackground, SiteFooter, SiteNav } from '@/components/site-chrome';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { href, text, tr } from '@/lib/i18n';
import { mount } from '@/mount';
import type { Text } from '@/site';
import QUICK_START from '@/snippets/quick-start.ts?highlight&lang=ts';

type Demo = {
  href: string;
  title: Text;
  subtitle: Text;
  description: Text;
  badge: 'MessagePort' | 'BroadcastChannel';
  icon: typeof Repeat;
};

const BADGE_CLASS: Record<Demo['badge'], string> = {
  MessagePort: 'bg-sky-500/15 text-sky-300 ring-sky-500/30',
  BroadcastChannel: 'bg-violet-500/15 text-violet-300 ring-violet-500/30'
};

type Feature = { label: string; title: Text; description: Text };

const features: Feature[] = [
  {
    label: 'Contract',
    title: { en: 'The receiver validates', ja: '受け取る側が検証する' },
    description: {
      en: 'The callee validates params before its handler runs, and the caller validates the result. Schemas come from zod, valibot, ArkType or any Standard Schema library, and the types are inferred from them.',
      ja: '呼び出された側はハンドラーを実行する前に params を検証し、呼び出した側は result を検証します。スキーマには zod、valibot、ArkType など Standard Schema に対応したライブラリを使え、型はそのスキーマから推論されます。'
    }
  },
  {
    label: 'Wire',
    title: { en: 'JSON-RPC 2.0', ja: 'JSON-RPC 2.0' },
    description: {
      en: 'Requests, notifications and error objects follow JSON-RPC 2.0. Values are sent by structured clone, so Map, Set, Date and typed arrays arrive as the same type.',
      ja: 'リクエスト、通知、エラーオブジェクトは JSON-RPC 2.0 に従います。値は structured clone で送るので、Map、Set、Date、型付き配列は同じ型のまま届きます。'
    }
  },
  {
    label: 'Cancel',
    title: { en: 'Abort reaches the handler', ja: 'abort がハンドラーに届く' },
    description: {
      en: 'Every call takes a timeout and an AbortSignal. Aborting rejects the call locally and fires ctx.signal in the handler running in the other window.',
      ja: 'すべての呼び出しにタイムアウトと AbortSignal を指定できます。abort すると呼び出しは手元で reject され、相手ウィンドウで実行中のハンドラーの ctx.signal も発火します。'
    }
  },
  {
    label: 'Reload',
    title: { en: 'The same peer reconnects', ja: '同じ Peer が再接続する' },
    description: {
      en: 'When the other window reloads, pending calls reject with IwpcConnectionLostError and the same Peer object connects again. A page restored from the back/forward cache reconnects too.',
      ja: '相手ウィンドウがリロードされると、保留中の呼び出しは IwpcConnectionLostError で reject され、同じ Peer オブジェクトが接続し直します。back/forward cache から復元されたページも再接続します。'
    }
  },
  {
    label: 'Settle',
    title: { en: 'Every call ends', ja: '呼び出しは必ず終わる' },
    description: {
      en: 'A call ends through its response, its timeout, its signal or the end of the session, whichever comes first. If a window vanishes without a message, the call ends at its timeout.',
      ja: '呼び出しは、レスポンス、タイムアウト、シグナル、セッションの終了のうち最初に起きたもので終わります。相手ウィンドウが何も告げずに消えた場合は、タイムアウトで終わります。'
    }
  },
  {
    label: 'Modes',
    title: { en: 'Three connection modes', ja: '3 つの接続モード' },
    description: {
      en: 'A popup or an iframe gets a dedicated MessagePort. A noopener window, which has no window reference, connects over a BroadcastChannel (same origin only). Any other pipe can carry a session as a custom transport.',
      ja: 'ポップアップと iframe は専用の MessagePort で接続します。ウィンドウ参照を持たない noopener ウィンドウは BroadcastChannel で接続します（同一オリジンのみ）。それ以外の通信路も、カスタムトランスポートとして使えます。'
    }
  }
];

const COUNTER: Pick<Demo, 'title' | 'subtitle' | 'icon'> = {
  title: { en: 'Counter sync', ja: 'カウンターの同期' },
  subtitle: { en: 'Notifications', ja: '通知' },
  icon: Repeat
};
const DIALOG: Pick<Demo, 'title' | 'subtitle' | 'icon'> = {
  title: { en: 'Async return values', ja: '非同期の戻り値' },
  subtitle: { en: 'await peer.call.method()', ja: 'await peer.call.method()' },
  icon: MessagesSquare
};
const FANOUT: Pick<Demo, 'title' | 'subtitle' | 'icon'> = {
  title: { en: 'Broadcast to all', ja: '全ウィンドウへの通知' },
  subtitle: { en: 'one notify per peer', ja: 'ピアごとに notify' },
  icon: Megaphone
};

const demos: Demo[] = [
  {
    ...COUNTER,
    href: './counter/postmessage/',
    description: {
      en: 'Each window increments the other with a notification, which has no return value. A second button makes a validated call that the child can reject.',
      ja: '2 つのウィンドウが、戻り値のない通知で互いのカウンターを増やします。もう 1 つのボタンは検証付きの呼び出しで、子が拒否することがあります。'
    },
    badge: 'MessagePort'
  },
  {
    ...COUNTER,
    href: './counter/broadcast/',
    description: {
      en: 'The same demo. The child opens with noopener, has no reference to the parent, and talks over its own BroadcastChannel session, usually on its own event loop.',
      ja: '同じデモです。子は noopener で開かれるので親への参照を持たず、専用の BroadcastChannel セッションで通信します。多くの場合、イベントループも別になります。'
    },
    badge: 'BroadcastChannel'
  },
  {
    ...DIALOG,
    href: './dialog/postmessage/',
    description: {
      en: "A child window serves as a remote dialog, and the parent awaits its typed result: a color, a confirmation or a text. Abort the call and the dialog's handler is told.",
      ja: '子ウィンドウをリモートのダイアログとして開き、型付きの結果（色、確認、テキスト）を親が await します。呼び出しを abort すると、ダイアログ側のハンドラーに伝わります。'
    },
    badge: 'MessagePort'
  },
  {
    ...DIALOG,
    href: './dialog/broadcast/',
    description: {
      en: 'The same dialog flow over a noopener popup: its own BroadcastChannel session and, usually, its own event loop, so its UI keeps responding while the parent is busy.',
      ja: '同じダイアログの流れを noopener のポップアップで行います。専用の BroadcastChannel セッションを使い、多くの場合イベントループも別なので、親が重い処理をしていてもダイアログの UI は応答します。'
    },
    badge: 'BroadcastChannel'
  },
  {
    ...FANOUT,
    href: './fanout/postmessage/',
    description: {
      en: 'One loop on the parent notifies every child it opened. Open several popups and each one counts up on every notification.',
      ja: '親が 1 つのループで、開いたすべての子に通知します。ポップアップを複数開くと、通知のたびにそれぞれのカウンターが増えます。'
    },
    badge: 'MessagePort'
  },
  {
    ...FANOUT,
    href: './fanout/broadcast/',
    description: {
      en: 'The same fan-out, but every popup is a noopener window with its own BroadcastChannel session. A stalled child does not hold up the others.',
      ja: '同じ一斉通知ですが、ポップアップはすべて noopener ウィンドウで、それぞれ専用の BroadcastChannel セッションを持ちます。1 つの子が止まっても、ほかの子への通知は滞りません。'
    },
    badge: 'BroadcastChannel'
  }
];

const EYEBROW =
  'font-mono text-xs uppercase tracking-widest text-muted-foreground';
const HEADING = 'text-2xl font-semibold tracking-tight sm:text-3xl';
const CODE = 'font-mono text-foreground';

function Home() {
  return (
    <PageBackground className='flex max-w-5xl flex-col gap-16 px-6 py-10 sm:py-16'>
      <header>
        <SiteNav />
      </header>
      <main className='flex flex-col gap-16'>
        <Hero />
        <QuickStart />
        <Verification />
        <Features />
        <Demos />
      </main>
      <SiteFooter />
    </PageBackground>
  );
}

function Hero() {
  return (
    <section className='flex flex-col items-center gap-6 text-center'>
      <Badge variant='outline' className='gap-1.5'>
        <span className='inline-block size-1.5 rounded-full bg-emerald-400' />
        {tr(
          'Type-safe RPC for browser windows',
          'ブラウザーのウィンドウ間で使う型安全な RPC'
        )}
      </Badge>
      <h1
        lang='en'
        className='max-w-3xl text-balance text-4xl font-semibold tracking-tight sm:text-6xl'
      >
        Inter-Window
        <br />
        <span className='bg-linear-to-br from-foreground to-foreground/60 bg-clip-text text-transparent'>
          Procedure Call
        </span>
      </h1>
      <p className='max-w-xl text-pretty wrap-phrase text-base text-muted-foreground sm:text-lg'>
        {tr(
          <>
            An RPC library for popups, tabs, iframes and noopener windows. Both
            windows share one contract, the receiving side validates every value
            against it, and messages are{' '}
            <span className='whitespace-nowrap'>JSON-RPC 2.0</span>. The
            connection protocol is specified in TLA+ and model-checked on every
            pull request.
          </>,
          <>
            ポップアップ、タブ、iframe、noopener ウィンドウの間で使う RPC
            ライブラリです。両方のウィンドウが 1
            つのコントラクトを共有し、受け取る側がすべての値をそれに照らして検証します。メッセージは{' '}
            <span className='whitespace-nowrap'>JSON-RPC 2.0</span>{' '}
            です。接続プロトコルは TLA+
            で仕様化し、プルリクエストごとにモデル検査しています。
          </>
        )}
      </p>
      <div className='mt-2 flex flex-col items-center gap-3 sm:flex-row'>
        <div className='inline-flex h-11 items-center gap-2 rounded-md border border-border bg-card px-4 font-mono text-sm text-foreground/90'>
          <span className='text-muted-foreground'>$</span>
          pnpm add @silurus/iwpc
        </div>
        <Button asChild size='lg' className='gap-2'>
          <a href={href('/docs/')}>
            {tr('Read the docs', 'ドキュメントを読む')}
            <ArrowRight className='size-4' />
          </a>
        </Button>
        <Button asChild size='lg' variant='outline'>
          <a href='#demos'>{tr('Try the demos', 'デモを試す')}</a>
        </Button>
      </div>
    </section>
  );
}

function QuickStart() {
  return (
    <section className='flex flex-col gap-4'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Quick start</span>
        <h2 className={HEADING}>
          {tr(
            'One contract, imported by both windows',
            '1 つのコントラクトを両方のウィンドウで読み込む'
          )}
        </h2>
      </div>
      <CodeBlock snippet={QUICK_START} filename='example.ts' />
    </section>
  );
}

function Verification() {
  const checked = tr(
    [
      'Every call settles, and it settles once.',
      'A late or duplicate response never settles another call.',
      'After a reload, both sides end up connected on the same session, or one of them has closed.',
      'A request delivered twice runs its handler once.',
      'Every property has a mutant, a model broken on purpose, that the check must catch.'
    ],
    [
      'どの呼び出しも必ず確定し、確定するのは 1 回だけです。',
      '遅れて届いた応答や重複した応答が、別の呼び出しを確定させることはありません。',
      'リロードのあとは、両側が同じセッションで接続した状態か、どちらかが閉じた状態に落ち着きます。',
      '同じリクエストが 2 回届いても、ハンドラーの実行は 1 回です。',
      '性質ごとに、意図的に壊したモデル（ミュータント）を用意し、検査がそれを検出することを確認しています。'
    ]
  );
  const notProven = tr(
    [
      'Sizes beyond the bounds. A pass covers a small number of page loads, calls and faults.',
      'Browser behaviour. That is covered by tests in Chromium, Firefox and WebKit, not by the model.',
      'Payloads, schema validation and origin checks. They are tested, not modelled.'
    ],
    [
      '上限を超える規模。検査が通ったと言えるのは、少数のページ読み込み、呼び出し、障害の範囲です。',
      'ブラウザーの挙動。モデルではなく、Chromium、Firefox、WebKit でのテストで確認しています。',
      'ペイロード、スキーマ検証、オリジンの確認。テストはしていますが、モデル化はしていません。'
    ]
  );
  return (
    <section id='verification' className='flex flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Verification</span>
        <h2 className={HEADING}>
          {tr(
            'The connection protocol is specified in TLA+ and model-checked',
            '接続プロトコルは TLA+ で仕様化し、モデル検査している'
          )}
        </h2>
        <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
          {tr(
            'The handshake, reloads, the back/forward cache and the life of every call are written as a TLA+ model. On every pull request TLC explores every reachable state of the model within fixed bounds, and a test explores the state machine of the implementation against the same model.',
            'ハンドシェイク、リロード、back/forward cache、そして個々の呼び出しの開始から終了までを、TLA+ のモデルとして記述しています。プルリクエストごとに、TLC が決められた上限の範囲でモデルの到達可能な状態をすべて探索し、別のテストが実装のステートマシンを同じモデルと突き合わせます。'
          )}
        </p>
      </div>
      <SpecFacts />
      <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
        <Card className='bg-card/40 backdrop-blur-sm'>
          <CardHeader className='gap-1'>
            <CardDescription className='font-mono text-xs uppercase tracking-wider'>
              Checked
            </CardDescription>
            <CardTitle>
              {tr('What the check establishes', '検査で確かめていること')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Points items={checked} />
          </CardContent>
        </Card>
        <Card className='bg-card/40 backdrop-blur-sm'>
          <CardHeader className='gap-1'>
            <CardDescription className='font-mono text-xs uppercase tracking-wider'>
              Not proven
            </CardDescription>
            <CardTitle>
              {tr('What it does not prove', '証明していないこと')}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <Points items={notProven} />
          </CardContent>
        </Card>
      </div>
      <div>
        <Button asChild variant='outline' className='gap-2'>
          <a href={href('/docs/verification/')}>
            {tr(
              'Properties, state counts and limits',
              '性質、状態数、限界の一覧'
            )}
            <ArrowRight className='size-4' />
          </a>
        </Button>
      </div>
    </section>
  );
}

function Points({ items }: { items: string[] }) {
  return (
    <ul className='flex list-disc flex-col gap-2 pl-4 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/70'>
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}

function Features() {
  return (
    <section id='features' className='flex flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Behaviour</span>
        <h2 className={HEADING}>
          {tr(
            'What the library does on each call and each reload',
            '呼び出しとリロードのたびにライブラリが行うこと'
          )}
        </h2>
        <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
          {tr(
            <>
              No runtime dependencies. React hooks are in{' '}
              <code className={CODE}>@silurus/iwpc/react</code>, and an
              in-memory transport for tests is in{' '}
              <code className={CODE}>@silurus/iwpc/testing</code>.
            </>,
            <>
              ランタイムの依存パッケージはありません。React のフックは{' '}
              <code className={CODE}>@silurus/iwpc/react</code>
              、テスト用のインメモリトランスポートは{' '}
              <code className={CODE}>@silurus/iwpc/testing</code> にあります。
            </>
          )}
        </p>
      </div>
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
        {features.map((feature) => (
          <Card key={feature.label} className='bg-card/40 backdrop-blur-sm'>
            <CardHeader className='gap-1'>
              <CardDescription className='font-mono text-xs uppercase tracking-wider'>
                {feature.label}
              </CardDescription>
              <CardTitle>{text(feature.title)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className='text-sm leading-relaxed text-muted-foreground'>
                {text(feature.description)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function Demos() {
  return (
    <section id='demos' className='flex scroll-mt-10 flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Demos</span>
        <h2 className={HEADING}>
          {tr(
            'Three patterns, two connection modes',
            '3 つのパターンを 2 つの接続モードで'
          )}
        </h2>
        <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
          {tr(
            'Each row is the same demo in two connection modes. The calls are the same; the difference is how the windows are connected.',
            '各行は、同じデモを 2 つの接続モードで動かしたものです。呼び出しのコードは同じで、違うのはウィンドウ同士のつなぎ方だけです。'
          )}
        </p>
      </div>
      <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
        {demos.map((demo) => (
          <DemoCard key={demo.href} {...demo} />
        ))}
      </div>
      <TransportNote />
    </section>
  );
}

function TransportNote() {
  return (
    <div className='rounded-lg border border-violet-500/20 bg-violet-500/5 p-5'>
      <div className='flex flex-col gap-2'>
        <span className='font-mono text-[11px] uppercase tracking-widest text-violet-300'>
          {tr('Why BroadcastChannel?', 'なぜ BroadcastChannel か')}
        </span>
        <p className='text-sm leading-relaxed text-foreground/90'>
          {tr(
            <>
              The default mode keeps <code className={CODE}>window.opener</code>
              : the parent hands the child one end of a dedicated{' '}
              <code className={CODE}>MessageChannel</code>, and no other script
              can observe the traffic. In the other mode the child opens with{' '}
              <code className={CODE}>noopener</code>, so the two windows are in{' '}
              <strong className='font-semibold'>
                separate browsing context groups
              </strong>{' '}
              and usually on independent event loops: heavy work in one window
              does not stall the other. They find each other through a{' '}
              <code className={CODE}>BroadcastChannel</code> (same origin only),
              which other same-origin scripts can also open. The API is the same
              in both modes.
            </>,
            <>
              既定のモードでは <code className={CODE}>window.opener</code>{' '}
              を残します。親が専用の{' '}
              <code className={CODE}>MessageChannel</code>{' '}
              の片方の端を子に渡すので、ほかのスクリプトから通信は見えません。もう一方のモードでは子を{' '}
              <code className={CODE}>noopener</code> で開くため、2
              つのウィンドウは
              <strong className='font-semibold'>
                別々の browsing context group
              </strong>
              に属し、多くの場合イベントループも独立します。片方のウィンドウで重い処理をしても、もう片方は止まりません。この場合、ウィンドウ同士は{' '}
              <code className={CODE}>BroadcastChannel</code>
              （同一オリジンのみ）で相手を見つけます。このチャンネルは、同一オリジンのほかのスクリプトからも開けます。API
              はどちらのモードでも同じです。
            </>
          )}
        </p>
      </div>
    </div>
  );
}

function DemoCard({
  href: to,
  title,
  subtitle,
  description,
  badge,
  icon: Icon
}: Demo) {
  return (
    <Card className='group flex flex-col overflow-hidden bg-card/40 backdrop-blur-sm transition-colors hover:bg-card/70'>
      <CardHeader className='gap-3'>
        <div className='flex items-center justify-between'>
          <div className='flex size-9 items-center justify-center rounded-md border border-border bg-background'>
            <Icon className='size-4 text-foreground/80' />
          </div>
          <span
            className={
              'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ' +
              BADGE_CLASS[badge]
            }
          >
            {badge}
          </span>
        </div>
        <div className='flex flex-col gap-1'>
          <CardTitle>{text(title)}</CardTitle>
          <CardDescription className='font-mono text-xs uppercase tracking-wider'>
            {text(subtitle)}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className='flex flex-1 flex-col justify-between gap-4'>
        <p className='text-sm leading-relaxed text-muted-foreground'>
          {text(description)}
        </p>
        <Button asChild variant='outline' className='justify-between'>
          <a href={to} target='_blank' rel='noopener noreferrer'>
            {tr('Open demo', 'デモを開く')}
            <ArrowRight className='size-4 transition-transform group-hover:translate-x-0.5' />
          </a>
        </Button>
      </CardContent>
    </Card>
  );
}

mount(<Home />);
