import { mount } from '@/mount';
import { FanoutParentBody } from '@/components/fanout-parent';
import SNIPPET from '@/snippets/fanout-broadcast.snippet.txt?highlight';

function Page() {
  return (
    <FanoutParentBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
      snippet={SNIPPET}
      intro={
        <>
          Same fan-out pattern as the postMessage demo. Each child opens with{' '}
          <code className='font-mono'>noopener</code> and runs on its own event
          loop, so a stalled child never blocks the parent or the other
          children.
        </>
      }
    />
  );
}

mount(<Page />);
