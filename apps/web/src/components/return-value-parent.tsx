import { IwpcAbortError, type Peer } from '@silurus/iwpc';
import { useIwpc, usePeerState } from '@silurus/iwpc/react';
import {
  AlertTriangle,
  Ban,
  Check,
  ExternalLink,
  Palette,
  TypeOutline,
  X
} from 'lucide-react';
import { useState } from 'react';

import { CodeBlock } from '@/components/code-block';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { WindowFrame, type Session } from '@/components/window-frame';
import type { Highlighted } from '@/lib/highlight';
import { dialogApi } from '@/snippets/dialog/contract';

type Result =
  | { kind: 'color'; value: string | null }
  | { kind: 'confirm'; value: boolean }
  | { kind: 'text'; value: string | null }
  | { kind: 'aborted' }
  | { kind: 'error'; value: string };

type Kind = 'color' | 'confirm' | 'text';
type Dialog = Peer<typeof dialogApi>;

// Generous timeout so the user has time to interact with the popup.
const DIALOG_TIMEOUT_MS = 5 * 60 * 1000;

type Props = {
  /** `noopener`: the popup runs over a BroadcastChannel session. */
  noopener: boolean;
  childRoute: string;
  session: Session;
  /** Single-paragraph description shown above the action buttons. */
  intro: React.ReactNode;
  contractSnippet: Highlighted;
  parentSnippet: Highlighted;
  childSnippet: Highlighted;
};

export function ReturnValueParentBody({
  noopener,
  childRoute,
  session,
  intro,
  contractSnippet,
  parentSnippet,
  childSnippet
}: Props) {
  const iwpc = useIwpc();
  const [busy, setBusy] = useState<null | Kind>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [abort, setAbort] = useState<AbortController | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const state = usePeerState(dialog);

  /** Opens a popup for `kind` and awaits the answer to `ask(dialog, options)`. */
  const run = async <T,>(
    kind: Kind,
    ask: (
      dialog: Dialog,
      options: { timeout: number; signal: AbortSignal }
    ) => Promise<T>
  ): Promise<T | undefined> => {
    if (iwpc === null) return undefined;
    const controller = new AbortController();
    setBusy(kind);
    setAbort(controller);
    setResult(null);
    let opened: Dialog | undefined;
    try {
      opened = await iwpc.open(`${childRoute}?kind=${kind}`, {
        remote: dialogApi,
        noopener,
        width: 520,
        height: 540,
        features: 'top=80,left=720',
        signal: controller.signal
      });
      setDialog(opened);
      return await ask(opened, {
        timeout: DIALOG_TIMEOUT_MS,
        signal: controller.signal
      });
    } catch (e) {
      setResult(
        e instanceof IwpcAbortError
          ? { kind: 'aborted' }
          : { kind: 'error', value: e instanceof Error ? e.message : String(e) }
      );
      return undefined;
    } finally {
      // The answer is in (or the call failed): this popup is done.
      opened?.close();
      setBusy(null);
      setAbort(null);
    }
  };

  return (
    <WindowFrame
      title='Async return values'
      role='Parent'
      session={session}
      status={state ?? 'idle'}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>The return-value pattern</CardTitle>
          <CardDescription>{intro}</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-4'>
          <div className='grid grid-cols-1 gap-3 md:grid-cols-3'>
            <RemoteAction
              label='Pick a color'
              icon={<Palette className='size-4' />}
              tone='violet'
              disabled={iwpc === null || busy !== null}
              busy={busy === 'color'}
              onClick={async () => {
                const value = await run('color', (d, o) => d.call.pickColor(o));
                if (value !== undefined) setResult({ kind: 'color', value });
              }}
            />
            <RemoteAction
              label='Confirm an action'
              icon={<AlertTriangle className='size-4' />}
              tone='amber'
              disabled={iwpc === null || busy !== null}
              busy={busy === 'confirm'}
              onClick={async () => {
                const value = await run('confirm', (d, o) =>
                  d.call.confirm({ message: 'Delete every file in /tmp?' }, o)
                );
                if (value !== undefined) setResult({ kind: 'confirm', value });
              }}
            />
            <RemoteAction
              label='Enter your name'
              icon={<TypeOutline className='size-4' />}
              tone='sky'
              disabled={iwpc === null || busy !== null}
              busy={busy === 'text'}
              onClick={async () => {
                const value = await run('text', (d, o) =>
                  d.call.enterText({ prompt: 'What should we call you?' }, o)
                );
                if (value !== undefined) setResult({ kind: 'text', value });
              }}
            />
          </div>
          <div className='flex items-center gap-3'>
            <Button
              variant='outline'
              size='sm'
              onClick={() => abort?.abort()}
              disabled={abort === null}
            >
              <Ban className='size-4' />
              Abort the call
            </Button>
            <span className='text-xs text-muted-foreground'>
              Aborting rejects the call here and tells the dialog&apos;s handler
              (<code className='font-mono'>ctx.signal</code>).
            </span>
          </div>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Last result</CardTitle>
          <CardDescription>
            Whatever the child popup most recently returned.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ResultDisplay result={result} />
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Code</CardTitle>
          <CardDescription>
            Both sides of the pattern. The parent awaits a typed value; the
            child turns user interaction into a procedure return.
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contractSnippet} filename='contract.ts' />
          <CodeBlock snippet={parentSnippet} filename='parent.tsx' />
          <CodeBlock snippet={childSnippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}

type Tone = 'violet' | 'amber' | 'sky';

const TONE_RING: Record<Tone, string> = {
  violet: 'hover:ring-violet-500/30',
  amber: 'hover:ring-amber-500/30',
  sky: 'hover:ring-sky-500/30'
};

function RemoteAction({
  label,
  icon,
  tone,
  disabled,
  busy,
  onClick
}: {
  label: string;
  icon: React.ReactNode;
  tone: Tone;
  disabled: boolean;
  busy: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type='button'
      onClick={onClick}
      disabled={disabled}
      className={`group flex flex-col items-start gap-3 rounded-lg border border-border bg-background/40 p-4 text-left ring-1 ring-inset ring-transparent transition-all hover:bg-background/70 disabled:cursor-not-allowed disabled:opacity-50 ${TONE_RING[tone]}`}
    >
      <div className='flex size-9 items-center justify-center rounded-md border border-border bg-background text-foreground/80'>
        {icon}
      </div>
      <div className='flex w-full items-center justify-between'>
        <span className='text-sm font-medium'>{label}</span>
        <ExternalLink className='size-3.5 text-muted-foreground transition-transform group-hover:translate-x-0.5' />
      </div>
      <span className='font-mono text-[10px] uppercase tracking-widest text-muted-foreground'>
        {busy ? 'awaiting…' : 'await call()'}
      </span>
    </button>
  );
}

function ResultDisplay({ result }: { result: Result | null }) {
  if (result === null) {
    return (
      <p className='font-mono text-sm text-muted-foreground'>
        // no result yet
      </p>
    );
  }
  if (result.kind === 'aborted') {
    return (
      <div className='flex items-center gap-3 rounded-lg border border-border bg-background/50 p-4'>
        <Ban className='size-5 text-muted-foreground' />
        <span className='font-mono text-sm text-muted-foreground'>
          IwpcAbortError — the call was aborted
        </span>
      </div>
    );
  }
  if (result.kind === 'error') {
    return (
      <div className='flex items-center gap-3 rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive-foreground'>
        <AlertTriangle className='size-4 text-destructive' />
        <span className='font-mono'>{result.value}</span>
      </div>
    );
  }
  if (result.kind === 'color') {
    if (result.value === null) return <Cancelled />;
    return (
      <div className='flex items-center gap-4 rounded-lg border border-border bg-background/50 p-4'>
        <div
          className='size-12 shrink-0 rounded-md ring-1 ring-inset ring-border'
          style={{ backgroundColor: result.value }}
        />
        <div className='flex flex-col'>
          <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
            color
          </span>
          <span className='font-mono text-lg text-foreground'>
            {result.value}
          </span>
        </div>
      </div>
    );
  }
  if (result.kind === 'confirm') {
    const ok = result.value;
    return (
      <div
        className={`flex items-center gap-3 rounded-lg border p-4 ${
          ok
            ? 'border-emerald-500/30 bg-emerald-500/10'
            : 'border-border bg-background/50'
        }`}
      >
        {ok ? (
          <Check className='size-5 text-emerald-400' />
        ) : (
          <X className='size-5 text-muted-foreground' />
        )}
        <span className='font-mono text-sm'>
          {ok ? 'true (confirmed)' : 'false (cancelled)'}
        </span>
      </div>
    );
  }
  // text
  if (result.value === null) return <Cancelled />;
  return (
    <div className='flex flex-col gap-2 rounded-lg border border-border bg-background/50 p-4'>
      <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
        text
      </span>
      <blockquote className='border-l-2 border-border ps-3 font-mono text-base text-foreground'>
        {result.value}
      </blockquote>
    </div>
  );
}

function Cancelled() {
  return (
    <div className='flex items-center gap-3 rounded-lg border border-border bg-background/50 p-4'>
      <X className='size-5 text-muted-foreground' />
      <span className='font-mono text-sm text-muted-foreground'>
        null (cancelled)
      </span>
    </div>
  );
}
