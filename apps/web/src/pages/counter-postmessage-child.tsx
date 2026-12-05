import { mount } from '@/mount';
import { CounterChildBody } from '@/components/counter-child';
import SNIPPET from '@/snippets/counter-postmessage-child.snippet.txt?highlight';

function Page() {
  return (
    <CounterChildBody
      transport='postMessage'
      transportLabel='postMessage'
      snippet={SNIPPET}
    />
  );
}

mount(<Page />);
