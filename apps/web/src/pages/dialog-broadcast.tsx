import { mount } from '@/mount';
import { ReturnValueParentBody } from '@/components/return-value-parent';
import PARENT_SNIPPET from '@/snippets/dialog-broadcast.parent-snippet.txt?highlight';
import CHILD_SNIPPET from '@/snippets/dialog-broadcast.child-snippet.txt?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
      childRoute='./child/'
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={
        <>
          Same return-value pattern as the postMessage demo, but the popup opens
          with <code className='font-mono'>noopener</code> — it runs on its{' '}
          <strong className='font-semibold text-foreground'>
            own event loop
          </strong>
          , so a long-running task in the parent never freezes the dialog. The
          real advantage of this transport is this thread isolation, not the
          call shape itself.
        </>
      }
    />
  );
}

mount(<Page />);
