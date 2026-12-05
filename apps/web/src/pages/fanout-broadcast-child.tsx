import { mount } from '@/mount';
import { FanoutChildBody } from '@/components/fanout-child';
import SNIPPET from '@/snippets/fanout-broadcast-child.snippet.txt?highlight';

function Page() {
  return (
    <FanoutChildBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
