import { ReturnValueChildBody } from '@/components/return-value-child';
import { mount } from '@/mount';
import SNIPPET from '@/snippets/dialog/child.tsx?highlight';
import CONTRACT from '@/snippets/dialog/contract.ts?highlight';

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
