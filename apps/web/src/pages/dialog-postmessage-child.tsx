import { mount } from '@/mount';
import { ReturnValueChildBody } from '@/components/return-value-child';

function Page() {
  return (
    <ReturnValueChildBody
      transport='postMessage'
      transportLabel='postMessage'
    />
  );
}

mount(<Page />);
