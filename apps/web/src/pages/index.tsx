import { ArrowRight, Megaphone, MessagesSquare, Repeat } from 'lucide-react';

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

type Session = 'MessagePort' | 'BroadcastChannel';

type Demo = {
  id: 'counter' | 'dialog' | 'fanout';
  title: Text;
  subtitle: Text;
  description: Text;
  icon: typeof Repeat;
};

const SESSIONS: { name: Session; path: string; className: string }[] = [
  {
    name: 'MessagePort',
    path: 'postmessage',
    className: 'bg-sky-500/15 text-sky-300 ring-sky-500/30'
  },
  {
    name: 'BroadcastChannel',
    path: 'broadcast',
    className: 'bg-violet-500/15 text-violet-300 ring-violet-500/30'
  }
];

type Idea = { label: string; title: Text; description: Text };

const ideas: Idea[] = [
  {
    label: 'Problem',
    title: {
      en: 'postMessage delivers one message',
      ja: 'postMessage は 1 通を届けるだけ'
    },
    description: {
      en: 'window.postMessage does not tie a response to its request, check what arrived, or report that the other window reloaded or closed. The library adds those parts, so one window can call a function in another and await the result.',
      ja: 'window.postMessage は、応答とリクエストの対応付けも、届いた値の確認も、相手ウィンドウのリロードや終了の通知も行いません。このライブラリがその部分を補い、別のウィンドウの関数を呼び出して結果を await できるようにします。'
    }
  },
  {
    label: 'Contract',
    title: { en: 'One shared contract', ja: 'コントラクトを共有する' },
    description: {
      en: 'A contract lists the procedures, each with a schema for its params and its result. Both windows import it. The callee validates params before its handler runs, the caller validates the result, and the TypeScript types are inferred from the same schemas.',
      ja: 'コントラクトには、プロシージャと、その params と result のスキーマを書きます。両方のウィンドウがこれを読み込みます。呼び出された側はハンドラーを実行する前に params を検証し、呼び出した側は result を検証します。TypeScript の型は同じスキーマから推論されます。'
    }
  },
  {
    label: 'Wire',
    title: { en: 'JSON-RPC 2.0 messages', ja: 'メッセージは JSON-RPC 2.0' },
    description: {
      en: 'Requests, notifications and error objects follow JSON-RPC 2.0. A call is answered with a result or an error. A notification has no answer. An error thrown by a handler arrives in the calling window as a typed error.',
      ja: 'リクエスト、通知、エラーオブジェクトは JSON-RPC 2.0 に従います。呼び出しには結果かエラーが返り、通知には何も返りません。ハンドラーが投げたエラーは、呼び出した側のウィンドウに型付きのエラーとして届きます。'
    }
  },
  {
    label: 'Protocol',
    title: {
      en: 'Formally verified for correctness (TLA+)',
      ja: '状態遷移の正当性を形式検証済み（TLA+）'
    },
    description: {
      en: 'The state transitions of the connection protocol (handshake, reloads, the end of every call) are written as a TLA+ model, and TLC checks them against the listed properties within fixed bounds. What is verified is the model. The implementation is not proven: a separate test explores its state machine against the same model.',
      ja: '接続プロトコル（ハンドシェイク、リロード、呼び出しの終了）を TLA+ のモデルとして記述し、その状態遷移が一覧にある性質を満たすことを、TLC が決められた上限の範囲で検査しています。検証の対象はモデルです。実装そのものは証明しておらず、別のテストでステートマシンを同じモデルと突き合わせています。'
    }
  }
];

const demos: Demo[] = [
  {
    id: 'counter',
    title: { en: 'Counter sync', ja: 'カウンターの同期' },
    subtitle: { en: 'Notifications', ja: '通知' },
    icon: Repeat,
    description: {
      en: 'Each window increments the other with a notification, which has no return value. A second button makes a validated call that the child can reject.',
      ja: '2 つのウィンドウが、戻り値のない通知で互いのカウンターを増やします。もう 1 つのボタンは検証付きの呼び出しで、子が拒否することがあります。'
    }
  },
  {
    id: 'dialog',
    title: { en: 'Async return values', ja: '非同期の戻り値' },
    subtitle: {
      en: 'await peer.call.method()',
      ja: 'await peer.call.method()'
    },
    icon: MessagesSquare,
    description: {
      en: "A child window serves as a remote dialog, and the parent awaits its typed result: a color, a confirmation or a text. Abort the call and the dialog's handler is told.",
      ja: '子ウィンドウをリモートのダイアログとして開き、型付きの結果（色、確認、テキスト）を親が await します。呼び出しを abort すると、ダイアログ側のハンドラーに伝わります。'
    }
  },
  {
    id: 'fanout',
    title: { en: 'Broadcast to all', ja: '全ウィンドウへの通知' },
    subtitle: { en: 'one notify per peer', ja: 'ピアごとに notify' },
    icon: Megaphone,
    description: {
      en: 'One loop on the parent notifies every child it opened. Open several popups and each one counts up on every notification.',
      ja: '親が 1 つのループで、開いたすべての子に通知します。ポップアップを複数開くと、通知のたびにそれぞれのカウンターが増えます。'
    }
  }
];

const EYEBROW =
  'font-mono text-xs uppercase tracking-widest text-muted-foreground';
const HEADING = 'text-2xl font-semibold tracking-tight sm:text-3xl';
const CODE = 'font-mono text-foreground';
const LINK =
  'text-foreground underline decoration-muted-foreground/60 underline-offset-4 transition-colors hover:decoration-foreground';

function Home() {
  return (
    <PageBackground className='flex max-w-5xl flex-col gap-16 px-6 py-10 sm:py-16'>
      <header>
        <SiteNav />
      </header>
      <main className='flex flex-col gap-16'>
        <Hero />
        <Concept />
        <Verification />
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
          'Popups, tabs, iframes, noopener windows',
          'ポップアップ、タブ、iframe、noopener ウィンドウ'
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
          'A library for typed function calls between browser windows.',
          'ブラウザーのウィンドウ間で、型付きの関数呼び出しを行うライブラリです。'
        )}
      </p>
      <div className='mt-2 flex flex-col items-center gap-3 sm:flex-row'>
        <Button asChild size='lg' className='gap-2'>
          <a href={href('/docs/')}>
            {tr('Getting started', 'はじめに')}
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

function Concept() {
  return (
    <section id='concept' className='flex flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Concept</span>
        <h2 className={HEADING}>
          {tr(
            'A function call from one window to another',
            'ウィンドウから別のウィンドウへの関数呼び出し'
          )}
        </h2>
      </div>
      <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
        {ideas.map((idea) => (
          <Card key={idea.label} className='bg-card/40 backdrop-blur-sm'>
            <CardHeader className='gap-1'>
              <CardDescription className='font-mono text-xs uppercase tracking-wider'>
                {idea.label}
              </CardDescription>
              <CardTitle className='wrap-phrase'>{text(idea.title)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className='text-sm leading-relaxed text-muted-foreground'>
                {text(idea.description)}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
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
        <span className={EYEBROW}>Formal verification</span>
        <h2 className={HEADING}>
          {tr(
            'State transitions formally verified for correctness (specified in TLA+, checked with TLC)',
            '状態遷移の正当性を形式検証済み（TLA+ で記述し、TLC で検査）'
          )}
        </h2>
        <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
          {tr(
            'This is a statement about the protocol model: TLC checks the properties below within fixed bounds, on every pull request. The implementation is tied to the model by a test and is not itself proven.',
            'これはプロトコルのモデルについての記述です。TLC が、下に挙げる性質を決められた上限の範囲で、プルリクエストごとに検査しています。実装はテストでモデルと突き合わせており、実装そのものを証明したわけではありません。'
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

function Demos() {
  return (
    <section id='demos' className='flex scroll-mt-10 flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className={EYEBROW}>Demos</span>
        <h2 className={HEADING}>
          {tr(
            'Three demos, each in two connection modes',
            '3 つのデモを、それぞれ 2 つの接続モードで'
          )}
        </h2>
        <p className='max-w-2xl text-sm leading-relaxed text-muted-foreground'>
          {tr(
            <>
              A popup or an iframe gets a dedicated{' '}
              <code className={CODE}>MessagePort</code>. A{' '}
              <code className={CODE}>noopener</code> window has no reference to
              its opener and connects over a{' '}
              <code className={CODE}>BroadcastChannel</code> (same origin only).
              The calls are the same in both. See{' '}
              <a className={LINK} href={href('/docs/connection-modes/')}>
                Connection modes
              </a>
              .
            </>,
            <>
              ポップアップと iframe は専用の{' '}
              <code className={CODE}>MessagePort</code> で接続します。
              <code className={CODE}>noopener</code>{' '}
              ウィンドウは開いた側への参照を持たないので、
              <code className={CODE}>BroadcastChannel</code>
              （同一オリジンのみ）で接続します。呼び出しのコードはどちらでも同じです。詳しくは
              <a className={LINK} href={href('/docs/connection-modes/')}>
                接続モード
              </a>
              を参照してください。
            </>
          )}
        </p>
      </div>
      <div className='grid grid-cols-1 gap-4 lg:grid-cols-3'>
        {demos.map((demo) => (
          <DemoCard key={demo.id} {...demo} />
        ))}
      </div>
    </section>
  );
}

function DemoCard({ id, title, subtitle, description, icon: Icon }: Demo) {
  return (
    <Card className='flex flex-col bg-card/40 backdrop-blur-sm'>
      <CardHeader className='gap-3'>
        <div className='flex size-9 items-center justify-center rounded-md border border-border bg-background'>
          <Icon className='size-4 text-foreground/80' />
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
        <div className='flex flex-col gap-2'>
          {SESSIONS.map((session) => (
            <Button
              key={session.path}
              asChild
              variant='outline'
              className='group justify-between'
            >
              <a
                href={`./${id}/${session.path}/`}
                target='_blank'
                rel='noopener noreferrer'
                aria-label={`${text(title)}: ${session.name}`}
              >
                <span
                  className={
                    'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ' +
                    session.className
                  }
                >
                  {session.name}
                </span>
                <ArrowRight className='size-4 transition-transform group-hover:translate-x-0.5' />
              </a>
            </Button>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

mount(<Home />);
