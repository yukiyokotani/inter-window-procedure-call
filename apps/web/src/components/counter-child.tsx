import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { Plus, Power, X } from 'lucide-react';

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
import { tr } from '@/lib/i18n';
import { useCounter } from '@/lib/use-counter';
import { childApi, parentApi } from '@/snippets/counter/contract';

type Props = {
  session: Session;
  contract: Highlighted;
  snippet: Highlighted;
};

export function CounterChildBody({ session, contract, snippet }: Props) {
  const counter = useCounter();
  const iwpc = useIwpc({
    serve: implement(childApi, {
      increment: () => void counter.add(1),
      // `by` is already validated here: a positive integer.
      add: ({ by }) => counter.add(by)
    })
  });
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  return (
    <WindowFrame
      title={tr('Counter: child', 'カウンター: 子')}
      role='Child'
      session={session}
      status={state}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Counter', 'カウンター')}</CardTitle>
          <CardDescription>
            {tr(
              'Calls go both ways. Each window keeps its own count: the other one changes only when you send the remote call.',
              '呼び出しは双方向に行えます。カウントはウィンドウごとに別々で、相手側の値が変わるのはリモートの呼び出しを送ったときだけです。'
            )}
          </CardDescription>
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
              {counter.count}
            </span>
          </div>
          <Button
            onClick={() => parent?.notify.increment()}
            disabled={state !== 'connected'}
          >
            <Plus className='size-4' />
            {tr('Increment parent remotely', '親のカウンターを増やす')}
          </Button>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Lifecycle', 'ライフサイクル')}</CardTitle>
          <CardDescription>
            {tr(
              <>
                <code className='font-mono'>iwpc.dispose()</code> says goodbye
                to the parent and closes the connection, but leaves the window
                open. Closing the window does the same before it goes.
              </>,
              <>
                <code className='font-mono'>iwpc.dispose()</code>{' '}
                は親に終了を通知して接続を閉じますが、ウィンドウは開いたままです。ウィンドウを閉じた場合も、閉じる直前に同じことが行われます。
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-wrap items-center gap-2'>
          <Button
            variant='outline'
            onClick={() => iwpc?.dispose()}
            disabled={iwpc === null}
          >
            <Power className='size-4' />
            dispose()
          </Button>
          <Button variant='destructive' onClick={() => window.close()}>
            <X className='size-4' />
            window.close()
          </Button>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Code', 'コード')}</CardTitle>
          <CardDescription>
            {tr('The child side, in full.', '子側のコード全体です。')}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contract} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}
