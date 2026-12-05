import { mount } from '@/mount';
import { CounterChildBody } from '@/components/counter-child';
import SNIPPET from '@/snippets/counter-broadcast-child.snippet.txt?highlight';

function Page() {
  return (
    <CounterChildBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
