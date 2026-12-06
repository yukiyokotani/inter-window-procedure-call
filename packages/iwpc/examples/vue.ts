import { implement } from '@silurus/iwpc';
import { useIwpc, useParent } from '@silurus/iwpc/vue';
import { ref } from 'vue';

import { childApi, parentApi } from './contract';

// Call it in the child page's root component: `<script setup>` or `setup()`.
export function useChild() {
  const lastLine = ref('');

  // One per window: created when the component is mounted, disposed when
  // it unmounts.
  const iwpc = useIwpc({
    serve: implement(childApi, {
      greet: ({ name }) => {
        lastLine.value = `greeted ${name}`;
        return `Hello, ${name}!`;
      }
    })
  });

  // Connects to the opener / parent frame once `iwpc` holds the instance.
  const { peer: parent, state } = useParent(iwpc, { remote: parentApi });

  const log = () => parent.value?.notify.log({ line: 'clicked' });

  // In the template: <button :disabled="state !== 'connected'" @click="log">
  return { state, lastLine, log };
}
