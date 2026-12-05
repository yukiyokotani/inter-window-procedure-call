import { ReturnValueParentBody } from '@/components/return-value-parent';
import { mount } from '@/mount';
import CHILD_SNIPPET from '@/snippets/dialog/child.tsx?highlight';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';
import PARENT_SNIPPET from '@/snippets/dialog/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      noopener
      session='BroadcastChannel'
      childRoute='./child/'
      contractSnippet={CONTRACT}
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={
        <>
          Same return-value pattern, but the popup opens with{' '}
          <code className='font-mono'>noopener</code>: it has no reference to
          the parent and talks over its own{' '}
          <strong className='font-semibold text-foreground'>
            BroadcastChannel session
          </strong>{' '}
          (same origin only). It usually runs on its own event loop, so a
          long-running task in the parent does not freeze the dialog.
        </>
      }
    />
  );
}

mount(<Page />);
