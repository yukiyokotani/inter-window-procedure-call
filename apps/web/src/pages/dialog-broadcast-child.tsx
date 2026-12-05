import { mount } from '@/mount';
import { ReturnValueChildBody } from '@/components/return-value-child';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';
import SNIPPET from '@/snippets/dialog/child.tsx?highlight';

function Page() {
  return (
    <ReturnValueChildBody
      session='BroadcastChannel'
      contractSnippet={CONTRACT}
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
