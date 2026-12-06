import { ArrowRight, Megaphone, MessagesSquare, Repeat } from 'lucide-react';
import type { ReactNode } from 'react';
import spec from 'virtual:iwpc-spec';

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
import { href, lang, text, tr } from '@/lib/i18n';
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

type Idea = { label: string; title: Text; description: ReactNode };

const CODE = 'font-mono text-foreground';

// What a reader gets, one thing per block. The formal verification has its
// own section right below, so it is not repeated here.
const ideas: Idea[] = [
  {
    label: 'Call',
    title: {
      en: 'Await a function that runs in another window',
      ja: '別のウィンドウの関数を await で呼び出し'
    },
    description: tr(
      <>
        Write a function in the popup or iframe, call it from the opener as{' '}
        <code className={CODE}>await child.call.greet({'{ name }'})</code>, and
        get its return value. You do not write the{' '}
        <code className={CODE}>postMessage</code> listeners, the matching of
        responses to requests, or the timeouts.
      </>,
      <>
        ポップアップや iframe の側に書いた関数を{' '}
        <code className={CODE}>await child.call.greet({'{ name }'})</code>{' '}
        の形で呼び、戻り値を受け取れます。
        <code className={CODE}>postMessage</code>{' '}
        の送受信、リクエストと応答の対応付け、タイムアウトを自分で書く必要はありません。
      </>
    )
  },
  {
    label: 'Types',
    title: {
      en: 'Typed arguments and results, validated on receipt',
      ja: '引数と戻り値に型、受け取る側で実行時検証'
    },
    description: tr(
      <>
        Describe each call once with schemas from zod, valibot or another
        Standard Schema library, and import that file in both windows. You get
        completion and type checking on every call. A value that does not match
        its schema is rejected by the window that receives it.
      </>,
      <>
        呼び出しの形を zod や valibot などのスキーマで 1
        か所に書き、両方のウィンドウで import
        します。補完と型チェックが効き、スキーマに合わない値は受け取った側が拒否します。
      </>
    )
  },
  {
    label: 'Reload',
    title: {
      en: 'No call left hanging after a reload or a close',
      ja: 'リロードやクローズでも宙に浮かない呼び出し'
    },
    description: tr(
      <>
        When the other window reloads or closes, calls that were in flight
        reject with <code className={CODE}>IwpcConnectionLostError</code>. After
        a reload, the same <code className={CODE}>Peer</code> object you hold
        connects again. A timeout or an abort also reaches the handler in the
        other window.
      </>,
      <>
        相手のウィンドウがリロードされたり閉じられたりすると、途中だった呼び出しは{' '}
        <code className={CODE}>IwpcConnectionLostError</code>{' '}
        で終わります。リロードの場合は、手元の同じ{' '}
        <code className={CODE}>Peer</code>{' '}
        オブジェクトが再接続します。タイムアウトと abort
        は、相手側のハンドラーにも伝わります。
      </>
    )
  },
  {
    label: 'Windows',
    title: {
      en: 'Popups, tabs, iframes, noopener windows, workers',
      ja: 'ポップアップ、タブ、iframe、noopener、Worker'
    },
    description: tr(
      <>
        The calling code is the same whatever is on the other side. For a
        cross-origin iframe you name the other origin. A{' '}
        <code className={CODE}>noopener</code> window must be same-origin. A
        worker, or any other channel, connects through a transport you pass in.
        Messages are JSON-RPC 2.0.
      </>,
      <>
        呼び出しのコードは、相手が何であっても同じです。クロスオリジンの iframe
        は、相手のオリジンを指定してつなぎます。
        <code className={CODE}>noopener</code>{' '}
        ウィンドウは同一オリジンに限ります。Worker
        などそれ以外の通信路は、トランスポートを渡してつなぎます。メッセージの形式は
        JSON-RPC 2.0 です。
      </>
    )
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
          'Typed function calls between browser windows.',
          'ブラウザーのウィンドウ間で使える、型付きの関数呼び出し'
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
            'Call a function in another window and await the result',
            '別のウィンドウの関数を、await で呼ぶ'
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
                {idea.description}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

const count = new Intl.NumberFormat(lang === 'ja' ? 'ja-JP' : 'en-US');
const pageLoads = Math.max(spec.bounds.MaxEpoch, spec.bounds.MaxParentEpoch);
const calls = Math.max(spec.bounds.ParentCalls, spec.bounds.ChildCalls);

function Verification() {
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
            'What is verified is a model of the protocol, within fixed bounds. The implementation is tested against that model and is not itself proven.',
            '検証の対象はプロトコルのモデルで、範囲には上限があります。実装はテストでモデルと突き合わせており、実装そのものの証明はしていません。'
          )}
        </p>
      </div>
      <Block
        label='Guaranteed'
        title={tr('Behaviour that is guaranteed', '保証している動作')}
      >
        <ul className={`${LIST} list-disc md:grid md:grid-cols-2 md:gap-x-10`}>
          {tr(
            <>
              <li>Every call gets a result or an error, exactly once.</li>
              <li>
                A late or duplicate response is never taken for the answer to
                another call.
              </li>
              <li>
                After the other window reloads, the two sides are connected
                again or the connection is closed. They do not stay stuck in
                between.
              </li>
              <li>A request delivered twice runs its handler once.</li>
              <li>
                When the caller times out or aborts, the handler on the other
                side is told.
              </li>
              <li>
                A disposed peer leaves no unanswered call and no timer behind,
                and sends nothing more.
              </li>
            </>,
            <>
              <li>どの呼び出しにも、結果かエラーが必ず 1 回だけ返ります。</li>
              <li>
                遅れて届いた応答や重複した応答が、別の呼び出しの結果として扱われることはありません。
              </li>
              <li>
                相手のウィンドウがリロードされたあとは、再びつながるか、接続が閉じるかのどちらかになります。その中間で止まったままにはなりません。
              </li>
              <li>
                同じリクエストが 2 回届いても、ハンドラーが実行されるのは 1
                回です。
              </li>
              <li>
                呼び出し側がタイムアウトするか abort
                すると、相手側のハンドラーにそれが伝わります。
              </li>
              <li>
                dispose
                したピアは、応答待ちの呼び出しもタイマーも残さず、以後は何も送信しません。
              </li>
            </>
          )}
        </ul>
      </Block>
      <Block label='Method' title={tr('How it is verified', '検証の方法')}>
        <div className='grid grid-cols-1 gap-6 lg:grid-cols-2'>
          <ol className={`${LIST} list-decimal`}>
            {tr(
              <>
                <li>
                  The protocol is written as a TLA+ model. TLC explores every
                  reachable state within the bounds and checks each property.
                  This runs on every pull request.
                </li>
                <li>
                  Mutation testing of the model. For each property there is a
                  model broken on purpose (a mutant), and the check has to
                  report it as a violation, which shows that the check works.
                </li>
                <li>
                  A test explores the state machine of the implementation (
                  <code className={CODE}>step</code>) against the same model,
                  within the bounds the test uses.
                </li>
                <li>
                  Playwright tests run the library in real browsers: Chromium,
                  Firefox and WebKit.
                </li>
              </>,
              <>
                <li>
                  プロトコルを TLA+ のモデルとして記述しています。TLC
                  が、上限の範囲で到達可能な状態をすべて探索し、各性質を検査します。これをプルリクエストごとに実行しています。
                </li>
                <li>
                  モデルのミューテーションテスト。性質ごとに、意図的に壊したモデル（ミュータント）を用意し、検査がそれを違反として報告することを要求します。検査が機能していることを確かめるためのものです。
                </li>
                <li>
                  実装の状態機械（<code className={CODE}>step</code>
                  ）を、テストで同じモデルと突き合わせて探索しています。対象は、テストで設定した上限の範囲です。
                </li>
                <li>
                  実際のブラウザー（Chromium、Firefox、WebKit）で、Playwright
                  のテストを実行しています。
                </li>
              </>
            )}
          </ol>
          <SpecFacts columns={2} />
        </div>
      </Block>
      <Block
        label='Not modelled'
        title={tr(
          'Left outside the formal verification',
          '形式検証の対象外としたもの'
        )}
      >
        <ul className={`${LIST} list-disc md:grid md:grid-cols-2 md:gap-x-10`}>
          {tr(
            <>
              <li>
                More reloads, calls and faults than the model has. The model is
                one connection between two windows, with up to {pageLoads} page
                loads of the child or of the parent, {calls} call in each
                direction and {spec.bounds.MaxFaults} lost or duplicated
                message; one reload is enough for messages of an old page to
                reach a new one. Larger numbers are covered by a nightly check
                with higher bounds and by load tests in real browsers (
                {count.format(spec.load.concurrentCalls)} concurrent calls).
              </li>
              <li>
                Browser behaviour. Playwright tests in Chromium, Firefox and
                WebKit confirm that the browsers behave as the model assumes.
              </li>
              <li>
                Payloads, schema validation and origin checks. Unit tests and
                tests in real browsers cover them, without a TLA+ model.
              </li>
              <li>
                The match between the code and the model. A test explores the
                state machine of the implementation over the same configurations
                and requires the same number of states and the same depth as the
                model, and it requires every mutant to be caught. This is a
                test, not a proof.
              </li>
            </>,
            <>
              <li>
                モデルより多い回数のリロード、呼び出し、障害。モデルが扱うのは 2
                つのウィンドウ間の接続 1 つで、子または親のページ読み込みが{' '}
                {pageLoads} 回まで、呼び出しが双方向に各 {calls}{' '}
                回、メッセージの消失または重複が {spec.bounds.MaxFaults}{' '}
                回までです（リロードが 1
                回あれば、古いページのメッセージが新しいページに届く状況が起こります）。これより多い回数は、上限を上げた毎晩の検査と、実際のブラウザーでの負荷テスト（同時{' '}
                {count.format(spec.load.concurrentCalls)}{' '}
                件の呼び出し）で確認しています。
              </li>
              <li>
                ブラウザーの挙動。ブラウザーがモデルの想定どおりに動くことを、Chromium、Firefox、WebKit
                での Playwright テストで確認しています。
              </li>
              <li>
                ペイロード、スキーマ検証、オリジンの確認。TLA+
                でのモデル化はせず、単体テストと実際のブラウザーでのテストで確認しています。
              </li>
              <li>
                コードとモデルの一致。実装の状態機械を同じ構成で探索し、状態数と深さがモデルと同じになること、ミュータントがすべて検出されることをテストで確認しています。これはテストであり、証明ではありません。
              </li>
            </>
          )}
        </ul>
      </Block>
      <div>
        <Button asChild variant='outline' className='gap-2'>
          <a href={href('/docs/verification/')}>
            {tr(
              'Properties, state counts and what is left outside',
              '性質、状態数、対象外としたものの一覧'
            )}
            <ArrowRight className='size-4' />
          </a>
        </Button>
      </div>
    </section>
  );
}

const LIST =
  'flex flex-col gap-2 pl-4 text-sm leading-relaxed text-muted-foreground marker:text-muted-foreground/70';

function Block({
  label,
  title,
  children
}: {
  label: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <Card className='bg-card/40 backdrop-blur-sm'>
      <CardHeader className='gap-1'>
        <CardDescription className='font-mono text-xs uppercase tracking-wider'>
          {label}
        </CardDescription>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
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
