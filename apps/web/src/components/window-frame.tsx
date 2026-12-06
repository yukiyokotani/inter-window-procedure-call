import type { PeerStatus } from '@silurus/iwpc';
import { AppWindow, Loader2, Wifi, WifiOff } from 'lucide-react';
import type { ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/** A peer's state, or `idle` for a window that has no peer yet. */
type Status = PeerStatus | 'idle';

export type Session = 'MessagePort' | 'BroadcastChannel';

type WindowFrameProps = {
  title: string;
  role: 'Parent' | 'Child';
  /** The session this page demonstrates. */
  session: Session;
  /** `null` hides the pill (a window with several peers shows them itself). */
  status?: Status | null;
  children: ReactNode;
};

const sessionColor: Record<Session, string> = {
  MessagePort: 'bg-sky-500/15 text-sky-300 ring-sky-500/30',
  BroadcastChannel: 'bg-violet-500/15 text-violet-300 ring-violet-500/30'
};

export function WindowFrame({
  title,
  role,
  session,
  status = 'idle',
  children
}: WindowFrameProps) {
  return (
    <div className='relative min-h-screen w-full overflow-hidden bg-background'>
      <div className='absolute inset-0 bg-grid opacity-30' />
      <div className='absolute inset-0 bg-radial-fade' />
      <div className='relative mx-auto flex max-w-3xl flex-col gap-6 p-6 sm:p-10'>
        <header className='flex flex-col gap-3'>
          <div className='flex items-center justify-between gap-3'>
            <div className='flex items-center gap-2 text-muted-foreground'>
              <AppWindow className='size-4' />
              <span className='text-xs uppercase tracking-widest'>
                {role} window
              </span>
            </div>
            {status !== null && <ConnectionPill status={status} />}
          </div>
          <h1 className='text-2xl font-semibold tracking-tight sm:text-3xl'>
            {title}
          </h1>
          <div className='flex flex-wrap items-center gap-2'>
            <span
              className={cn(
                'inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset',
                sessionColor[session]
              )}
            >
              {session}
            </span>
          </div>
        </header>
        <main className='flex flex-col gap-4'>{children}</main>
      </div>
    </div>
  );
}

function ConnectionPill({ status }: { status: Status }) {
  if (status === 'idle') {
    return <Badge variant='secondary'>No peer yet</Badge>;
  }
  if (status === 'connecting') {
    return (
      <Badge variant='secondary' className='gap-1.5'>
        <Loader2 className='size-3 animate-spin' />
        Connecting…
      </Badge>
    );
  }
  if (status === 'reconnecting') {
    return (
      <Badge variant='secondary' className='gap-1.5'>
        <Loader2 className='size-3 animate-spin' />
        Reconnecting…
      </Badge>
    );
  }
  if (status === 'connected') {
    return (
      <Badge variant='success' className='gap-1.5'>
        <Wifi className='size-3' />
        Connected
      </Badge>
    );
  }
  return (
    <Badge variant='destructive' className='gap-1.5'>
      <WifiOff className='size-3' />
      Disconnected
    </Badge>
  );
}
