import {
  ArrowRight,
  BookOpen,
  Megaphone,
  MessagesSquare,
  Repeat
} from 'lucide-react';

import { CodeBlock } from '@/components/code-block';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { mount } from '@/mount';
import QUICK_START from '@/snippets/quick-start.ts?highlight&lang=ts';

type Demo = {
  href: string;
  title: string;
  subtitle: string;
  description: string;
  badge: 'MessagePort' | 'BroadcastChannel';
  icon: typeof Repeat;
};

const BADGE_CLASS: Record<Demo['badge'], string> = {
  MessagePort: 'bg-sky-500/15 text-sky-300 ring-sky-500/30',
  BroadcastChannel: 'bg-violet-500/15 text-violet-300 ring-violet-500/30'
};

const README_URL =
  'https://github.com/yukiyokotani/inter-window-procedure-call/tree/main/packages/iwpc#readme';

type Feature = { label: string; title: string; description: string };

const features: Feature[] = [
  {
    label: 'Contract',
    title: 'Validated where it lands',
    description:
      'The callee validates params before its handler runs, and the caller validates the result. Bring zod, valibot, ArkType or any Standard Schema library; the types are inferred from the same schemas.'
  },
  {
    label: 'Wire',
    title: 'JSON-RPC 2.0',
    description:
      'Requests, notifications and error objects follow JSON-RPC 2.0, carried as structured-clone values, so Map, Set, Date and typed arrays arrive as themselves.'
  },
  {
    label: 'Cancel',
    title: 'Abort reaches the handler',
    description:
      'Every call takes a timeout and an AbortSignal. Aborting rejects the call locally and fires ctx.signal in the handler running in the other window.'
  },
  {
    label: 'Reload',
    title: 'The same peer reconnects',
    description:
      'When the other window reloads, pending calls reject with IwpcConnectionLostError and the same Peer object connects again. Pages restored from the back/forward cache resume too.'
  },
  {
    label: 'Settle',
    title: 'Every call ends',
    description:
      'A call ends through its response, its timeout, its signal or the end of the session, whichever comes first. A window that vanishes costs you at most the timeout.'
  },
  {
    label: 'Verified',
    title: 'Model-checked protocol',
    description:
      'The handshake, reloads and the life of every call are specified in TLA+ and checked with TLC on every pull request. The implementation core is a pure function explored against that model.'
  }
];

const demos: Demo[] = [
  {
    href: './counter/postmessage/',
    title: 'Counter sync',
    subtitle: 'Fire-and-forget RPC',
    description:
      'Each side increments the other. The simplest pattern: serve a handler, call it from the other window. No return value. Plus a validated call the child can reject.',
    badge: 'MessagePort',
    icon: Repeat
  },
  {
    href: './counter/broadcast/',
    title: 'Counter sync',
    subtitle: 'Fire-and-forget RPC',
    description:
      'Same demo. The child opens with noopener, has no reference to the parent, and talks over its own BroadcastChannel session — usually on its own event loop.',
    badge: 'BroadcastChannel',
    icon: Repeat
  },
  {
    href: './dialog/postmessage/',
    title: 'Async return values',
    subtitle: 'await peer.call.method()',
    description:
      "Open a child window as a remote dialog and await a typed result — pick a color, confirm, or enter text. Abort the call and the dialog's handler is told.",
    badge: 'MessagePort',
    icon: MessagesSquare
  },
  {
    href: './dialog/broadcast/',
    title: 'Async return values',
    subtitle: 'await peer.call.method()',
    description:
      'Same dialog flow over a noopener popup: its own BroadcastChannel session and, usually, its own event loop, so its UI stays responsive even when the parent is busy.',
    badge: 'BroadcastChannel',
    icon: MessagesSquare
  },
  {
    href: './fanout/postmessage/',
    title: 'Broadcast to all',
    subtitle: 'one notify per peer',
    description:
      'One loop on the parent notifies every child it opened. Fire-and-forget. Open several popups and watch them tick together.',
    badge: 'MessagePort',
    icon: Megaphone
  },
  {
    href: './fanout/broadcast/',
    title: 'Broadcast to all',
    subtitle: 'one notify per peer',
    description:
      'Same fan-out, but every popup is a noopener window with its own BroadcastChannel session. A stalled child does not hold up the others.',
    badge: 'BroadcastChannel',
    icon: Megaphone
  }
];

function Home() {
  return (
    <div className='relative min-h-screen overflow-hidden'>
      <div className='absolute inset-0 bg-grid opacity-30' />
      <div className='absolute inset-0 bg-radial-fade' />
      <div className='relative mx-auto flex max-w-5xl flex-col gap-16 px-6 py-10 sm:py-16'>
        <header>
          <Nav />
        </header>
        <main className='flex flex-col gap-16'>
          <Hero />
          <QuickStart />
          <Features />
          <Demos />
        </main>
        <Footer />
      </div>
    </div>
  );
}

function QuickStart() {
  return (
    <section className='flex flex-col gap-4'>
      <div className='flex flex-col gap-2'>
        <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
          Quick start
        </span>
        <h2 className='text-2xl font-semibold tracking-tight sm:text-3xl'>
          Write the contract once. Call it from either side.
        </h2>
      </div>
      <CodeBlock snippet={QUICK_START} filename='example.ts' />
    </section>
  );
}

function Features() {
  return (
    <section id='features' className='flex flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
          Guarantees
        </span>
        <h2 className='text-2xl font-semibold tracking-tight sm:text-3xl'>
          What holds when a window reloads, closes or races
        </h2>
        <p className='max-w-2xl text-sm text-muted-foreground'>
          No runtime dependencies. React hooks ship in{' '}
          <code className='font-mono text-foreground'>@silurus/iwpc/react</code>
          , an in-memory transport for tests in{' '}
          <code className='font-mono text-foreground'>
            @silurus/iwpc/testing
          </code>
          .
        </p>
      </div>
      <div className='grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3'>
        {features.map((feature) => (
          <Card key={feature.label} className='bg-card/40 backdrop-blur-sm'>
            <CardHeader className='gap-1'>
              <CardDescription className='font-mono text-xs uppercase tracking-wider'>
                {feature.label}
              </CardDescription>
              <CardTitle>{feature.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className='text-sm leading-relaxed text-muted-foreground'>
                {feature.description}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function Nav() {
  return (
    <nav className='flex items-center justify-between'>
      <div className='flex items-center gap-2'>
        <div className='flex size-7 items-center justify-center rounded-md border border-border bg-card font-mono text-[11px] font-semibold tracking-widest text-foreground/80'>
          IW
        </div>
        <span className='font-mono text-sm text-muted-foreground'>
          @silurus/iwpc
        </span>
      </div>
      <div className='flex items-center gap-1'>
        <Button asChild variant='ghost' size='sm'>
          <a href={README_URL} target='_blank' rel='noopener noreferrer'>
            <BookOpen className='size-4' />
            Docs
          </a>
        </Button>
        <Button asChild variant='ghost' size='sm'>
          <a
            href='https://github.com/yukiyokotani/inter-window-procedure-call'
            target='_blank'
            rel='noopener noreferrer'
          >
            <GithubMark />
            GitHub
          </a>
        </Button>
      </div>
    </nav>
  );
}

function Hero() {
  return (
    <section className='flex flex-col items-center gap-6 text-center'>
      <Badge variant='outline' className='gap-1.5'>
        <span className='inline-block size-1.5 rounded-full bg-emerald-400' />
        Type-safe RPC for browser windows
      </Badge>
      <h1 className='max-w-3xl text-balance text-4xl font-semibold tracking-tight sm:text-6xl'>
        Inter-Window
        <br />
        <span className='bg-linear-to-br from-foreground to-foreground/60 bg-clip-text text-transparent'>
          Procedure Call
        </span>
      </h1>
      <p className='max-w-xl text-balance text-base text-muted-foreground sm:text-lg'>
        Call popups, tabs, iframes and noopener windows like local functions.
        One schema-validated contract types both sides, JSON-RPC 2.0 goes on the
        wire, and the connection protocol is specified in TLA+ and
        model-checked.
      </p>
      <div className='mt-2 flex flex-col items-center gap-3 sm:flex-row'>
        <div className='inline-flex items-center gap-2 rounded-md border border-border bg-card px-4 py-2 font-mono text-sm text-foreground/90'>
          <span className='text-muted-foreground'>$</span>
          pnpm add @silurus/iwpc
        </div>
        <Button asChild size='lg' className='gap-2'>
          <a href='#demos'>
            Try the demos
            <ArrowRight className='size-4' />
          </a>
        </Button>
      </div>
    </section>
  );
}

function Demos() {
  return (
    <section id='demos' className='flex flex-col gap-6'>
      <div className='flex flex-col gap-2'>
        <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
          Demos
        </span>
        <h2 className='text-2xl font-semibold tracking-tight sm:text-3xl'>
          Three patterns, two connection modes
        </h2>
        <p className='max-w-2xl text-sm text-muted-foreground'>
          Each row is the same demo in two connection modes. The call shape is
          identical — the difference is how the windows are connected.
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
          Why BroadcastChannel?
        </span>
        <p className='text-sm leading-relaxed text-foreground/90'>
          The default mode keeps{' '}
          <code className='font-mono text-foreground'>window.opener</code>: the
          parent hands the child one end of a dedicated{' '}
          <code className='font-mono text-foreground'>MessageChannel</code>, and
          nobody else can observe the traffic. In the other mode the child opens
          with <code className='font-mono text-foreground'>noopener</code>, so
          the two windows are in{' '}
          <strong className='font-semibold'>
            separate browsing context groups
          </strong>{' '}
          and usually on independent event loops: heavy work in one window does
          not stall the other. They find each other through a{' '}
          <code className='font-mono text-foreground'>BroadcastChannel</code>{' '}
          (same origin only) and the API is identical.
        </p>
      </div>
    </div>
  );
}

function DemoCard({
  href,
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
          <CardTitle>{title}</CardTitle>
          <CardDescription className='font-mono text-xs uppercase tracking-wider'>
            {subtitle}
          </CardDescription>
        </div>
      </CardHeader>
      <CardContent className='flex flex-1 flex-col justify-between gap-4'>
        <p className='text-sm leading-relaxed text-muted-foreground'>
          {description}
        </p>
        <Button asChild variant='outline' className='justify-between'>
          <a href={href} target='_blank' rel='noopener noreferrer'>
            Open demo
            <ArrowRight className='size-4 transition-transform group-hover:translate-x-0.5' />
          </a>
        </Button>
      </CardContent>
    </Card>
  );
}

function GithubMark() {
  return (
    <svg
      viewBox='0 0 16 16'
      fill='currentColor'
      aria-hidden='true'
      className='size-4'
    >
      <path d='M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38v-1.32c-2.23.48-2.7-1.07-2.7-1.07-.36-.92-.89-1.17-.89-1.17-.73-.5.06-.49.06-.49.8.06 1.23.83 1.23.83.72 1.23 1.88.88 2.34.67.07-.52.28-.88.5-1.08-1.78-.2-3.65-.89-3.65-3.96 0-.87.31-1.59.83-2.15-.08-.21-.36-1.03.08-2.15 0 0 .67-.22 2.2.82a7.66 7.66 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.12.16 1.94.08 2.15.52.56.83 1.28.83 2.15 0 3.08-1.87 3.76-3.65 3.95.29.25.55.74.55 1.5v2.22c0 .21.15.46.55.38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8z' />
    </svg>
  );
}

function Footer() {
  return (
    <footer className='flex flex-col items-center gap-2 border-t border-border pt-8 text-xs text-muted-foreground'>
      <span>
        MIT licensed. v1 is a rewrite; the{' '}
        <a className='underline underline-offset-4' href={README_URL}>
          README
        </a>{' '}
        has the full documentation and the migration guide from 0.x.
      </span>
      <span>Built with Vite, React, Tailwind CSS, and shadcn/ui.</span>
    </footer>
  );
}

mount(<Home />);
