import { type IwpcOptions, useIwpcReady, useIwpcWindow } from '@silurus/iwpc';
import { Plus, Power, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { CodeBlock } from '@/components/code-block';
import type { Highlighted } from '@/lib/highlight';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from '@/components/ui/card';
import { WindowFrame } from '@/components/window-frame';
import { PROCEDURES } from '@/lib/procedures';
import { readinessToStatus } from '@/lib/readiness';

type Transport = NonNullable<IwpcOptions['transport']>;

type Props = {
  transport: Transport;
  transportLabel: 'postMessage' | 'BroadcastChannel';
  snippet: Highlighted;
};

export function CounterChildBody({
  transport,
  transportLabel,
  snippet
}: Props) {
  const iwpcWindow = useIwpcWindow({ debug: true, transport });
  const readiness = useIwpcReady(iwpcWindow);
  const [count, setCount] = useState(0);

  const incrementCounter = useCallback(() => {
    setCount((c) => c + 1);
  }, []);

  useEffect(() => {
    iwpcWindow?.register(PROCEDURES.INCREMENT_COUNTER, incrementCounter);
    return () => {
      iwpcWindow?.unregister(PROCEDURES.INCREMENT_COUNTER);
    };
  }, [iwpcWindow, incrementCounter]);

  return (
    <WindowFrame
      title='Counter — Child'
      role='Child'
      transport={transportLabel}
      windowId={iwpcWindow?.windowId}
      parentId={iwpcWindow?.parentWindowId}
      status={readinessToStatus(readiness)}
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
              {count}
            </span>
          </div>
          <Button
            onClick={() =>
              void iwpcWindow?.parentIwpcWindow
                ?.invoke(PROCEDURES.INCREMENT_COUNTER, undefined)
                .catch(console.warn)
            }
            disabled={!iwpcWindow?.parentIwpcWindow}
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
            <code className='font-mono'>dispose()</code> tears down the IWPC
            wiring but leaves the window open;
            <code className='font-mono'> close()</code> also closes the window.
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-wrap items-center gap-2'>
          <Button
            variant='outline'
            onClick={() => iwpcWindow?.dispose()}
            disabled={!iwpcWindow}
          >
            <Power className='size-4' />
            dispose()
          </Button>
          <Button
            variant='destructive'
            onClick={() => iwpcWindow?.close()}
            disabled={!iwpcWindow}
          >
            <X className='size-4' />
            close()
          </Button>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>Code</CardTitle>
          <CardDescription>The child side, in full.</CardDescription>
        </CardHeader>
        <CardContent>
          <CodeBlock snippet={snippet} filename='child.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}
