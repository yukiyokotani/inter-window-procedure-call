import { mount } from '@/mount';
import { CounterParentBody } from '@/components/counter-parent';
import SNIPPET from '@/snippets/counter-broadcast.snippet.txt?highlight';

function Page() {
  return (
    <CounterParentBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
      snippet={SNIPPET}
      intro={
        <>
          Same counter demo. The child opens with{' '}
          <code className='font-mono'>noopener</code> and runs on its{' '}
          <strong className='font-semibold text-foreground'>
            own event loop
          </strong>{' '}
          — a busy parent never freezes the child, and vice versa.
        </>
      }
    />
  );
}

mount(<Page />);
