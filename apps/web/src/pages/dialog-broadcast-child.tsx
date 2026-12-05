import { mount } from '@/mount';
import { ReturnValueChildBody } from '@/components/return-value-child';

function Page() {
  return (
    <ReturnValueChildBody
      transport='broadcastChannel'
      transportLabel='BroadcastChannel'
    />
  );
}

mount(<Page />);
