import type { Peer } from '@silurus/iwpc';
import { useIwpc, usePeerState } from '@silurus/iwpc/react';
import { ExternalLink, Megaphone } from 'lucide-react';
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
import { tr } from '@/lib/i18n';
import { childApi } from '@/snippets/fanout/contract';

type Child = Peer<typeof childApi>;

type Props = {
  /** `noopener`: every child runs over its own BroadcastChannel session. */
  noopener: boolean;
  session: Session;
  intro: React.ReactNode;
  contract: Highlighted;
  snippet: Highlighted;
};

const OPEN_OPTS = { width: 480, height: 460 };

export function FanoutParentBody({
  noopener,
  session,
  intro,
  contract,
  snippet
}: Props) {
  const iwpc = useIwpc();
  const [children, setChildren] = useState<Child[]>([]);
  const [broadcastCount, setBroadcastCount] = useState(0);

  const openChild = async () => {
    const offset = children.length * 24;
    try {
      const child = await iwpc?.open('./child/', {
        ...OPEN_OPTS,
        remote: childApi,
        noopener,
        features: `top=${80 + offset},left=${720 + offset}`
      });
      if (child !== undefined) setChildren((all) => [...all, child]);
    } catch (e) {
      console.error(e);
    }
  };

  // One peer per child: fan out by notifying each of them. A notification
  // to a child that is not connected right now is dropped.
  const broadcastIncrement = () => {
    for (const child of children) child.notify.increment();
    setBroadcastCount((c) => c + 1);
  };

  return (
    <WindowFrame
      title={tr('Broadcast to all', '全ウィンドウへの通知')}
      role='Parent'
      session={session}
      status={null}
    >
      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('One to many', '1 対多')}</CardTitle>
          <CardDescription>{intro}</CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-6'>
          <div className='flex items-center justify-between rounded-lg border border-border bg-background/50 p-6'>
            <div className='flex flex-col gap-1'>
              <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
                {tr('Children open', '開いている子')}
              </span>
              <span className='font-mono text-3xl font-semibold tabular-nums'>
                {children.length}
              </span>
            </div>
            <div className='flex flex-col gap-1 text-right'>
              <span className='font-mono text-xs uppercase tracking-widest text-muted-foreground'>
                {tr('Broadcasts sent', '通知した回数')}
              </span>
              <span className='font-mono text-3xl font-semibold tabular-nums'>
                {broadcastCount}
              </span>
            </div>
          </div>
          <div className='flex flex-wrap items-center gap-2'>
            <Button onClick={openChild} disabled={iwpc === null}>
              <ExternalLink className='size-4' />
              {tr('Open another child', '子をもう 1 つ開く')}
            </Button>
            <Button
              variant='outline'
              onClick={broadcastIncrement}
              disabled={children.length === 0}
            >
              <Megaphone className='size-4' />
              {tr('Broadcast +1 to ALL children', 'すべての子に +1 を通知')}
            </Button>
          </div>
          {children.length > 0 && (
            <ul className='flex flex-wrap gap-2'>
              {children.map((child, i) => (
                <ChildState key={i} child={child} index={i} />
              ))}
            </ul>
          )}
          <p className='text-xs text-muted-foreground'>
            {tr(
              <>
                Open several popups, arrange them so that all are visible, and
                click <em>Broadcast</em>. One click increments the counter in
                every child.
              </>,
              'ポップアップを複数開き、すべて見えるように並べてから通知のボタンを押してください。1 回のクリックで、すべての子のカウンターが増えます。'
            )}
          </p>
        </CardContent>
      </Card>

      <Card className='bg-card/60 backdrop-blur-sm'>
        <CardHeader>
          <CardTitle>{tr('Code', 'コード')}</CardTitle>
          <CardDescription>
            {tr(
              'One loop over the peers on the parent, the same handler on every child.',
              '親側ではピアに対するループを 1 つ、子側ではすべて同じハンドラーを使います。'
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          <CodeBlock snippet={contract} filename='contract.ts' />
          <CodeBlock snippet={snippet} filename='parent.tsx' />
        </CardContent>
      </Card>
    </WindowFrame>
  );
}

function ChildState({ child, index }: { child: Child; index: number }) {
  const state = usePeerState(child);
  return (
    <li className='inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-[11px] text-muted-foreground'>
      {tr('child', '子')} {index + 1}
      <span className='text-foreground/90'>{state}</span>
    </li>
  );
}
