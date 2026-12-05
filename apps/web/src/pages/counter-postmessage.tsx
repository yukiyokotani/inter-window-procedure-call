import { mount } from '@/mount';
import { CounterParentBody } from '@/components/counter-parent';
import SNIPPET from '@/snippets/counter-postmessage.snippet.txt?highlight';

function Page() {
  return (
    <CounterParentBody
      transport='postMessage'
      transportLabel='postMessage'
      snippet={SNIPPET}
      intro={
        <>
          Either side calls{' '}
          <code className='font-mono'>INCREMENT_COUNTER</code> on the other.
          Fire-and-forget — no return value. The legacy{' '}
          <code className='font-mono'>postMessage</code> transport keeps
          <code className='font-mono'> window.opener</code> wired up, so the
          parent and child share an event loop.
        </>
      }
    />
  );
}

mount(<Page />);
