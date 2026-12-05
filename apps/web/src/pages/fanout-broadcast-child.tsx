import { mount } from '@/mount';
import { FanoutChildBody } from '@/components/fanout-child';
import CONTRACT from '@/snippets/fanout/contract.ts?highlight';
import SNIPPET from '@/snippets/fanout/child.tsx?highlight';

function Page() {
  return (
    <FanoutChildBody
      session='BroadcastChannel'
      contract={CONTRACT}
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
