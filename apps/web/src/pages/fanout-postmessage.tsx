import { FanoutParentBody } from '@/components/fanout-parent';
import { tr } from '@/lib/i18n';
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
      intro={tr(
        <>
          The parent opens several popups and notifies each of them once from
          one loop. Every child that serves{' '}
          <code className='font-mono'>increment</code> runs its handler. Each
          child has its own dedicated MessagePort, so the children cannot see
          one another&apos;s traffic.
        </>,
        <>
          親が複数のポップアップを開き、1 つのループでそれぞれに 1
          回ずつ通知します。<code className='font-mono'>increment</code>{' '}
          を提供しているすべての子で、ハンドラーが実行されます。子はそれぞれ専用の
          MessagePort を持つので、ほかの子の通信は見えません。
        </>
      )}
    />
  );
}

mount(<Page />);
