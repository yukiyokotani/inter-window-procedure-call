import { mount } from '@/mount';
import { CounterChildBody } from '@/components/counter-child';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';
import SNIPPET from '@/snippets/counter/child.tsx?highlight';

function Page() {
  return (
    <CounterChildBody
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
