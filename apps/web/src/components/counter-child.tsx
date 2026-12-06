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
      title='Counter — Child'
      role='Child'
      session={session}
      status={state}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Shared counter</CardTitle>
          <CardDescription>
            Calls flow both ways. This window&apos;s count is independent from
            the parent&apos;s — incrementing one does not touch the other unless
            you fire the remote call.
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-6'>
          <div className='flex items-center justify-between rounded-lg border border-border bg-background/50 p-6'>
            <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
              Count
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
            Increment parent remotely
          </Button>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Lifecycle</CardTitle>
          <CardDescription>
            <code className='font-mono'>iwpc.dispose()</code> says goodbye to
            the parent and tears down the wiring but leaves the window open;
            closing the window does the same on its way out.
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
          <CardTitle>Code</CardTitle>
          <CardDescription>The child side, in full.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contract} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}
