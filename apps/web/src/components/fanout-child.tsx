import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/react';
import { useState } from 'react';

import { CodeBlock } from '@/components/code-block';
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
      title={tr('Broadcast listener', '通知を受け取る側')}
      role='Child'
      session={session}
      status={state}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>
            {tr('Local counter', 'このウィンドウのカウンター')}
          </CardTitle>
          <CardDescription>
            {tr(
              <>
                This counter goes up each time the parent sends the{' '}
                <code className='font-mono'>increment</code> notification. A
                notification has no return value.
              </>,
              <>
                親が <code className='font-mono'>increment</code>{' '}
                の通知を送るたびに、このカウンターが増えます。通知に戻り値はありません。
              </>
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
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
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Code', 'コード')}</CardTitle>
          <CardDescription>
            {tr('The child side.', '子側のコードです。')}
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
