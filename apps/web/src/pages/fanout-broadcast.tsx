import { FanoutParentBody } from '@/components/fanout-parent';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/fanout/contract.ts?highlight';
import SNIPPET from '@/snippets/fanout/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <FanoutParentBody
      noopener
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={
        <>
          Same fan-out pattern. Each child opens with{' '}
          <code className='font-mono'>noopener</code> and has its own
          BroadcastChannel session, usually on its own event loop, so a stalled
          child never blocks the parent or the other children.
        </>
      }
    />
  );
}

mount(<Page />);
