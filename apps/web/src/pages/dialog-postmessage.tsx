import { ReturnValueParentBody } from '@/components/return-value-parent';
import { mount } from '@/mount';
import CHILD_SNIPPET from '@/snippets/dialog/child.tsx?highlight';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';
import PARENT_SNIPPET from '@/snippets/dialog/parent.port.tsx?highlight';

function Page() {
  return (
    <ReturnValueParentBody
      noopener={false}
      session='MessagePort'
      childRoute='./child/'
      contractSnippet={CONTRACT}
      parentSnippet={PARENT_SNIPPET}
      childSnippet={CHILD_SNIPPET}
      intro={
        <>
          The return-value pattern over a{' '}
          <strong className='font-semibold text-foreground'>
            dedicated MessagePort
          </strong>
          . The call shape is identical to the BroadcastChannel demo — what
          differs is that the popup is opened normally, keeps{' '}
          <code className='font-mono'>window.opener</code>, and may share the
          parent&apos;s event loop. Pick this when you want the simplest setup,
          or when the popup is cross-origin; pick the{' '}
          <code className='font-mono'>noopener</code> session when the popup
          must stay responsive whatever the parent is doing.
        </>
      }
    />
  );
}

mount(<Page />);
