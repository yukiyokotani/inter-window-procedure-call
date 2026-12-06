import { FanoutChildBody } from '@/components/fanout-child';
import { mount } from '@/mount';
import SNIPPET from '@/snippets/fanout/child.tsx?highlight';
import CONTRACT from '@/snippets/fanout/contract.ts?highlight';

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
