import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { AlertTriangle, Ban, Check, Send, X } from 'lucide-react';
import { useMemo, useState } from 'react';

import { CodeBlock } from '@/components/code-block';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { WindowFrame, type Session } from '@/components/window-frame';
import type { Highlighted } from '@/lib/highlight';
import { dialogApi, parentApi } from '@/snippets/dialog/contract';

type Kind = 'color' | 'confirm' | 'text';

const KIND_TITLE: Record<Kind, string> = {
  color: 'Pick a color',
  confirm: 'Confirm action',
  text: 'Enter text'
};

const SWATCHES = [
  '#ef4444',
  '#f97316',
  '#eab308',
  '#22c55e',
  '#06b6d4',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899'
];

type Props = {
  session: Session;
  contractSnippet: Highlighted;
  snippet: Highlighted;
};

type Pending =
  | { kind: 'color'; resolve: (v: string | null) => void }
  | { kind: 'confirm'; message: string; resolve: (v: boolean) => void }
  | { kind: 'text'; prompt: string; resolve: (v: string | null) => void };

function kindFromUrl(): Kind | null {
  const k = new URLSearchParams(window.location.search).get('kind');
  return k === 'color' || k === 'confirm' || k === 'text' ? k : null;
}

export function ReturnValueChildBody({
  session,
  contractSnippet,
  snippet
}: Props) {
  const [kind] = useState(kindFromUrl);
  const [pending, setPending] = useState<Pending | null>(null);
  const [cancelled, setCancelled] = useState(false);

  // Each handler waits for the user. The parent aborting its call fires
  // `ctx.signal`: the dialog has nobody to answer any more.
  const iwpc = useIwpc({
    serve: implement(dialogApi, {
      pickColor: (_, { signal }) =>
        ask<string | null>(signal, (resolve) =>
          setPending({ kind: 'color', resolve })
        ),
      confirm: ({ message }, { signal }) =>
        ask<boolean>(signal, (resolve) =>
          setPending({ kind: 'confirm', message, resolve })
        ),
      enterText: ({ prompt }, { signal }) =>
        ask<string | null>(signal, (resolve) =>
          setPending({ kind: 'text', prompt, resolve })
        )
    })
  });
  const { state } = useParent(iwpc, { remote: parentApi });

  function ask<T>(
    signal: AbortSignal,
    show: (resolve: (value: T) => void) => void
  ): Promise<T> {
    return new Promise<T>((resolve) => {
      show(resolve);
      signal.addEventListener(
        'abort',
        () => {
          setPending(null);
          setCancelled(true);
        },
        { once: true }
      );
    });
  }

  const settle = <T,>(resolve: (v: T) => void, value: T) => {
    resolve(value);
    setPending(null);
    // Let the answer flush before this window goes away.
    window.setTimeout(() => window.close(), 120);
  };

  return (
    <WindowFrame
      title={kind ? KIND_TITLE[kind] : 'Remote dialog'}
      role='Child'
      session={session}
      status={state}
    >
      {kind === null ? (
        <UnknownKindCard />
      ) : (
        <>
          {cancelled && <CancelledByParent />}
          {kind === 'color' ? (
            <ColorPickerCard
              pending={pending?.kind === 'color' ? pending : null}
              onPick={(v) => {
                if (pending?.kind === 'color') settle(pending.resolve, v);
              }}
            />
          ) : kind === 'confirm' ? (
            <ConfirmDialogCard
              pending={pending?.kind === 'confirm' ? pending : null}
              onSettle={(v) => {
                if (pending?.kind === 'confirm') settle(pending.resolve, v);
              }}
            />
          ) : (
            <TextPromptCard
              pending={pending?.kind === 'text' ? pending : null}
              onSettle={(v) => {
                if (pending?.kind === 'text') settle(pending.resolve, v);
              }}
            />
          )}
        </>
      )}
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Code</CardTitle>
          <CardDescription>
            The dialog side: handlers that resolve when the user answers.
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contractSnippet} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}

function CancelledByParent() {
  return (
    <div
      role='status'
      className='flex items-center gap-3 rounded-lg border border-border bg-background/50 p-4'
    >
      <Ban className='size-5 text-muted-foreground' />
      <span className='text-sm'>
        The parent cancelled this request: the handler&apos;s signal fired.
      </span>
    </div>
  );
}

function ColorPickerCard({
  pending,
  onPick
}: {
  pending: { kind: 'color' } | null;
  onPick: (hex: string | null) => void;
}) {
  const isPending = pending !== null;
  return (
    <Card className='bg-card/60 backdrop-blur-sm'>
      <CardHeader>
        <CardTitle>Pick a color</CardTitle>
        <CardDescription>
          Click any swatch — the hex string is returned to the parent
          window&apos;s awaited call.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-5'>
        <WaitingHint isPending={isPending} />
        <div className='grid grid-cols-4 gap-3 sm:grid-cols-8'>
          {SWATCHES.map((hex) => (
            <button
              key={hex}
              type='button'
              disabled={!isPending}
              onClick={() => onPick(hex)}
              className='group relative aspect-square rounded-lg ring-1 ring-inset ring-border transition-transform hover:scale-105 disabled:cursor-not-allowed disabled:opacity-50'
              style={{ backgroundColor: hex }}
              aria-label={hex}
            >
              <span className='pointer-events-none absolute inset-x-0 -bottom-5 text-center font-mono text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100'>
                {hex}
              </span>
            </button>
          ))}
        </div>
        <div className='flex justify-end'>
          <Button
            variant='outline'
            onClick={() => onPick(null)}
            disabled={!isPending}
          >
            <X className='size-4' />
            Cancel
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ConfirmDialogCard({
  pending,
  onSettle
}: {
  pending: { kind: 'confirm'; message: string } | null;
  onSettle: (v: boolean) => void;
}) {
  const isPending = pending !== null;
  const message = pending?.message ?? 'Are you sure you want to continue?';
  return (
    <Card className='bg-card/60 backdrop-blur-sm'>
      <CardHeader>
        <CardTitle>Confirm action</CardTitle>
        <CardDescription>
          The parent passed a message as an argument. The child returns a
          boolean.
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-6'>
        <WaitingHint isPending={isPending} />
        <div className='flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-4'>
          <AlertTriangle className='mt-0.5 size-5 shrink-0 text-amber-400' />
          <p className='text-sm leading-relaxed text-foreground/90'>
            {message}
          </p>
        </div>
        <div className='flex flex-wrap items-center justify-end gap-2'>
          <Button
            variant='outline'
            onClick={() => onSettle(false)}
            disabled={!isPending}
          >
            <X className='size-4' />
            Cancel
          </Button>
          <Button onClick={() => onSettle(true)} disabled={!isPending}>
            <Check className='size-4' />
            Confirm
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function TextPromptCard({
  pending,
  onSettle
}: {
  pending: { kind: 'text'; prompt: string } | null;
  onSettle: (v: string | null) => void;
}) {
  const isPending = pending !== null;
  const prompt = pending?.prompt ?? 'What is your name?';
  const [value, setValue] = useState('');
  return (
    <Card className='bg-card/60 backdrop-blur-sm'>
      <CardHeader>
        <CardTitle>Enter text</CardTitle>
        <CardDescription>
          The parent supplies a prompt; the child returns the entered string (or{' '}
          <code className='font-mono'>null</code> on cancel).
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-5'>
        <WaitingHint isPending={isPending} />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (isPending) onSettle(value);
          }}
          className='flex flex-col gap-3'
        >
          <label className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
            {prompt}
          </label>
          <Input
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            disabled={!isPending}
          />
          <div className='flex items-center justify-end gap-2'>
            <Button
              type='button'
              variant='outline'
              onClick={() => onSettle(null)}
              disabled={!isPending}
            >
              <X className='size-4' />
              Cancel
            </Button>
            <Button type='submit' disabled={!isPending || value.length === 0}>
              <Send className='size-4' />
              Submit
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

function WaitingHint({ isPending }: { isPending: boolean }) {
  const text = useMemo(
    () =>
      isPending
        ? 'Parent is awaiting your response…'
        : 'Waiting for the parent to invoke this dialog.',
    [isPending]
  );
  return (
    <p className='text-xs text-muted-foreground'>
      <span
        className={
          isPending
            ? 'inline-block size-1.5 rounded-full bg-emerald-400 me-2 align-middle'
            : 'inline-block size-1.5 rounded-full bg-muted-foreground/50 me-2 align-middle'
        }
      />
      {text}
    </p>
  );
}

function UnknownKindCard() {
  return (
    <Card className='bg-card/60 backdrop-blur-sm'>
      <CardHeader>
        <CardTitle>Unknown kind</CardTitle>
        <CardDescription>
          This window expects <code className='font-mono'>?kind=color</code>,
          <code className='font-mono'> ?kind=confirm</code>, or
          <code className='font-mono'> ?kind=text</code> in the URL.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
