import { mount } from '@/mount';
import { ReturnValueParentBody } from '@/components/return-value-parent';
import PARENT_SNIPPET from '@/snippets/dialog-postmessage.parent-snippet.txt?highlight';
import CHILD_SNIPPET from '@/snippets/dialog-postmessage.child-snippet.txt?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      transport='postMessage'
      transportLabel='postMessage'
      childRoute='./child'
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={
        <>
          The return-value pattern over the legacy{' '}
          <code className='font-mono'>postMessage</code> transport. The call
          shape is identical to the BroadcastChannel demo — what differs is
          that{' '}
          <strong className='font-semibold text-foreground'>
            the child shares the parent&apos;s event loop
          </strong>
          . Pick this transport when you want the simplest setup; pick
          BroadcastChannel when the child runs alongside a busy parent.
        </>
      }
    />
  );
}

mount(<Page />);
