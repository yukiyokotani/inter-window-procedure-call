import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { CodeBlock } from '@/components/code-block';
import type { Highlighted } from '@/lib/highlight';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { WindowFrame, type Session } from '@/components/window-frame';
import { childApi, parentApi } from '@/snippets/fanout/contract';

type Props = {
  session: Session;
  contract: Highlighted;
  snippet: Highlighted;
};

export function FanoutChildBody({ session, contract, snippet }: Props) {
  const [count, setCount] = useState(0);
  const iwpc = useIwpc({
    serve: implement(childApi, { increment: () => setCount((c) => c + 1) })
  });
  const { state } = useParent(iwpc, { remote: parentApi });

  return (
    <WindowFrame
      title='Broadcast listener'
      role='Child'
      session={session}
      status={state}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Local counter</CardTitle>
          <CardDescription>
            This counter ticks up every time the parent notifies its{' '}
            <code className='font-mono'>increment</code>. No return value — just
            a fan-out notification.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className='flex items-center justify-between rounded-lg border border-border bg-background/50 p-6'>
            <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
              Count
            </span>
            <span
              data-testid='count'
              className='font-mono text-5xl font-semibold tabular-nums'
            >
              {count}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Code</CardTitle>
          <CardDescription>The child side.</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contract} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}
