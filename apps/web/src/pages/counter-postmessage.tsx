import { CounterParentBody } from '@/components/counter-parent';
import { tr } from '@/lib/i18n';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';
import SNIPPET from '@/snippets/counter/parent.ts?highlight';

function Page() {
  return (
    <CounterParentBody
      noopener={false}
      session='MessagePort'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={tr(
        <>
          Either side tells the other to{' '}
          <code className='font-mono'>increment</code>: a notification, so no
          return value. The popup is opened without{' '}
          <code className='font-mono'>noopener</code>, so the two windows
          handshake over <code className='font-mono'>window.opener</code> and
          then talk over a{' '}
          <strong className='font-semibold text-foreground'>
            dedicated MessagePort
          </strong>{' '}
          that no other script can observe.
        </>,
        <>
          どちらの側からも、相手に <code className='font-mono'>increment</code>{' '}
          を送れます。これは通知なので、戻り値はありません。ポップアップは{' '}
          <code className='font-mono'>noopener</code> なしで開くので、2
          つのウィンドウは <code className='font-mono'>window.opener</code>{' '}
          経由でハンドシェイクを行い、その後は
          <strong className='font-semibold text-foreground'>
            専用の MessagePort
          </strong>
          で通信します。このポートは、ほかのスクリプトからは見えません。
        </>
      )}
    />
  );
}

mount(<Page />);
