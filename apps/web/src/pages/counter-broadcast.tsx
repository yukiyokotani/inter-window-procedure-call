import { CounterParentBody } from '@/components/counter-parent';
import { tr } from '@/lib/i18n';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';
import SNIPPET from '@/snippets/counter/parent.broadcast.tsx?highlight';

function Page() {
  return (
    <CounterParentBody
      noopener
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={tr(
        <>
          The same counter demo. The child opens with{' '}
          <code className='font-mono'>noopener</code>, so it has no reference to
          this window and runs in its own browsing context group (usually on its
          own event loop). Each connection gets its own{' '}
          <strong className='font-semibold text-foreground'>
            BroadcastChannel session
          </strong>
          , same origin only.
        </>,
        <>
          同じカウンターのデモです。子は{' '}
          <code className='font-mono'>noopener</code>{' '}
          で開くので、このウィンドウへの参照を持たず、別の browsing context
          group
          で動きます（多くの場合、イベントループも別です）。接続ごとに専用の
          <strong className='font-semibold text-foreground'>
            BroadcastChannel セッション
          </strong>
          を使います。同一オリジン限定です。
        </>
      )}
    />
  );
}

mount(<Page />);
