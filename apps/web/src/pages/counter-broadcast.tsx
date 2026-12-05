import { mount } from '@/mount';
import { CounterParentBody } from '@/components/counter-parent';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';
import SNIPPET from '@/snippets/counter/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <CounterParentBody
      noopener
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={
        <>
          Same counter demo. The child opens with{' '}
          <code className='font-mono'>noopener</code>, so it has no reference to
          this window and runs in its own browsing context group (usually its
          own event loop). Each connection gets its own{' '}
          <strong className='font-semibold text-foreground'>
            BroadcastChannel session
          </strong>
          , same-origin only.
        </>
      }
    />
  );
}

mount(<Page />);
