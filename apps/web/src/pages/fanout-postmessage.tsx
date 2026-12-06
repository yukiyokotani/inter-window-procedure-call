import { FanoutParentBody } from '@/components/fanout-parent';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/fanout/contract.ts?highlight';
import SNIPPET from '@/snippets/fanout/parent.port.tsx?highlight';

function Page() {
  return (
    <FanoutParentBody
      noopener={false}
      session='MessagePort'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={
        <>
          The parent opens several popups and notifies each of them once from
          one loop. Every child that serves{' '}
          <code className='font-mono'>increment</code> runs its handler. Each
          child has its own dedicated MessagePort, so the children cannot see
          one another&apos;s traffic.
        </>
      }
    />
  );
}

mount(<Page />);
