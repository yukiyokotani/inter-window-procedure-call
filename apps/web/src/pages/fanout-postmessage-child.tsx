import { mount } from '@/mount';
import { FanoutChildBody } from '@/components/fanout-child';
import SNIPPET from '@/snippets/fanout-postmessage-child.snippet.txt?highlight';

function Page() {
  return (
    <FanoutChildBody
      transport='postMessage'
      transportLabel='postMessage'
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
