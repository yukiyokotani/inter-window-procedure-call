import { CounterChildBody } from '@/components/counter-child';
import { mount } from '@/mount';
import SNIPPET from '@/snippets/counter/child.tsx?highlight';
import CONTRACT from '@/snippets/counter/contract.ts?highlight';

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
