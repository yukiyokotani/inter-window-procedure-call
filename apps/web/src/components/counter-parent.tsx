import type { PeerStatus } from '@silurus/iwpc';
import { ExternalLink, Minus, Plus, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

import { CodeBlock } from '@/components/code-block';
import { PlainTsNote } from '@/components/plain-ts-note';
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
import { tr } from '@/lib/i18n';
import { useStarted } from '@/lib/use-started';
import { startParent } from '@/snippets/counter/parent';

type Props = {
  /** `noopener`: the child runs over a BroadcastChannel session. */
  noopener: boolean;
  session: Session;
  intro: React.ReactNode;
  contract: Highlighted;
  snippet: Highlighted;
};

export function CounterParentBody({
  noopener,
  session,
  intro,
  contract,
  snippet
}: Props) {
  const [count, setCount] = useState(0);
  const [state, setState] = useState<PeerStatus | null>(null);
  // The iwpc part is the plain module in `snippets/counter/parent.ts`.
  const parent = useStarted((guard) =>
    startParent({ count: guard(setCount), child: guard(setState) }, noopener)
  );
  const [by, setBy] = useState('5');
  const [outcome, setOutcome] = useState<{
    kind: 'ok' | 'error';
    text: string;
  } | null>(null);

  const openChild = async () => {
    try {
      await parent?.openChild();
    } catch (e) {
      console.error(e);
    }
  };

  // The number goes out as typed: the sender does not validate, the child does.
  const addToChild = async () => {
    try {
      const total = await parent?.addToChild(Number(by));
      if (total === undefined) return;
      setOutcome({
        kind: 'ok',
        text: tr(
          `child count is now ${total}`,
          `子のカウントは ${total} になりました`
        )
      });
    } catch (e) {
      setOutcome({
        kind: 'error',
        text: e instanceof Error ? e.message : String(e)
      });
    }
  };

  return (
    <WindowFrame
      title={tr('Counter: parent', 'カウンター: 親')}
      role='Parent'
      session={session}
      status={state ?? 'idle'}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Counter', 'カウンター')}</CardTitle>
          <CardDescription>{intro}</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-6'>
          <div className='flex items-center justify-between rounded-lg border border-border bg-background/50 p-6'>
            <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
              {tr('Count', 'カウント')}
            </span>
            <span
              data-testid='count'
              className='font-mono text-5xl font-semibold tabular-nums'
            >
              {count}
            </span>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <Button variant='secondary' onClick={() => parent?.add(-1)}>
              <Minus className='size-4' />
              {tr('Local −', 'ローカルで −')}
            </Button>
            <Button onClick={() => parent?.add(1)}>
              <Plus className='size-4' />
              {tr('Local +', 'ローカルで +')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Child window', '子ウィンドウ')}</CardTitle>
          <CardDescription>
            {tr(
              'Open the child in a popup. The second button increments the counter in the child window.',
              '子をポップアップで開きます。2 つ目のボタンは、子ウィンドウのカウンターを増やします。'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-wrap items-center gap-2'>
          <Button onClick={openChild} disabled={parent === null}>
            <ExternalLink className='size-4' />
            {tr('Open child', '子を開く')}
          </Button>
          <Button
            variant='outline'
            onClick={() => parent?.incrementChild()}
            disabled={state !== 'connected'}
          >
            <Plus className='size-4' />
            {tr('Increment child remotely', '子のカウンターを増やす')}
          </Button>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Validation', '検証')}</CardTitle>
          <CardDescription>
            {tr(
              <>
                The child&apos;s contract accepts a positive whole number. Send
                anything else (<code className='font-mono'>0</code>,{' '}
                <code className='font-mono'>-3</code>,{' '}
                <code className='font-mono'>1.5</code>): the child rejects it
                before its handler runs, and the call here rejects with{' '}
                <code className='font-mono'>IwpcInvalidParamsError</code>, which
                carries the schema&apos;s issues.
              </>,
              <>
                子のコントラクトが受け付けるのは正の整数です。それ以外の値（
                <code className='font-mono'>0</code>、
                <code className='font-mono'>-3</code>、
                <code className='font-mono'>1.5</code>
                ）を送ると、子はハンドラーを実行する前にそれを拒否します。こちら側の呼び出しは{' '}
                <code className='font-mono'>IwpcInvalidParamsError</code> で
                reject
                され、スキーマが報告した問題点（issues）がそこに入ります。
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <div className='flex flex-wrap items-center gap-2'>
            <Input
              aria-label={tr('Amount to add', '加える数')}
              type='number'
              className='w-28'
              value={by}
              onChange={(e) => setBy(e.target.value)}
            />
            <Button
              variant='outline'
              onClick={addToChild}
              disabled={state !== 'connected'}
            >
              <ShieldCheck className='size-4' />
              {tr('Add to child', '子に加算する')}
            </Button>
          </div>
          {outcome !== null && (
            <p
              role='status'
              data-testid='add-outcome'
              className={
                outcome.kind === 'ok'
                  ? 'font-mono text-sm text-emerald-400'
                  : 'font-mono text-sm text-destructive'
              }
            >
              {outcome.text}
            </p>
          )}
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Code', 'コード')}</CardTitle>
          <CardDescription>
            {tr(
              'The contract both windows share, and the parent side. The child side has the same shape.',
              '両方のウィンドウが共有するコントラクトと、親側のコードです。子側も同じ形をしています。'
            )}{' '}
            <PlainTsNote />
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contract} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='parent.ts' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}
