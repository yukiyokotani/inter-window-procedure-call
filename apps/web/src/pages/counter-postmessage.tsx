import { CounterParentBody } from '@/components/counter-parent';
import { mount } from '@/mount';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';
import SNIPPET from '@/snippets/counter/parent.port.tsx?highlight';

function Page() {
  return (
    <CounterParentBody
      noopener={false}
      session='MessagePort'
      contract={CONTRACT}
      snippet={SNIPPET}
      intro={
        <>
          Either side tells the other to{' '}
          <code className='font-mono'>increment</code>: a notification, so no
          return value. The popup is opened normally, so the two windows
          handshake over <code className='font-mono'>window.opener</code> and
          then talk over a{' '}
          <strong className='font-semibold text-foreground'>
            dedicated MessagePort
          </strong>{' '}
          that nobody else can observe.
        </>
      }
    />
  );
}

mount(<Page />);
