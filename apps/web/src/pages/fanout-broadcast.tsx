import { FanoutParentBody } from '@/components/fanout-parent';
import { tr } from '@/lib/i18n';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/fanout/contract.ts?highlight';
import SNIPPET from '@/snippets/fanout/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <FanoutParentBody
      noopener
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={tr(
        <>
          The same fan-out. Each child opens with{' '}
          <code className='font-mono'>noopener</code> and has its own
          BroadcastChannel session, usually on its own event loop, so a stalled
          child does not block the parent or the other children.
        </>,
        <>
          同じ一斉通知です。子はそれぞれ{' '}
          <code className='font-mono'>noopener</code> で開かれ、専用の
          BroadcastChannel
          セッションを持ちます。多くの場合イベントループも別なので、1
          つの子が止まっても、親やほかの子を止めることはありません。
        </>
      )}
    />
  );
}

mount(<Page />);
