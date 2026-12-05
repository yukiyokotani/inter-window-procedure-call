import { mount } from '@/mount';
import { FanoutParentBody } from '@/components/fanout-parent';
import SNIPPET from '@/snippets/fanout-postmessage.snippet.txt?highlight';

function Page() {
  return (
    <FanoutParentBody
      transport='postMessage'
      transportLabel='postMessage'
      snippet={SNIPPET}
      intro={
        <>
          The parent opens several popups and fires{' '}
          <code className='font-mono'>
            broadcast(&apos;INCREMENT_COUNTER&apos;)
          </code>{' '}
          once. Every child that registered the procedure runs its handler. The
          sender does <em>not</em> receive its own broadcast.
        </>
      }
    />
  );
}

mount(<Page />);
