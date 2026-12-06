// @vitest-environment node
import { renderToString } from 'react-dom/server';
import * as v from 'valibot';
import { expect, it } from 'vitest';

import { defineContract } from '../contract';

const parentApi = defineContract({ hello: { result: v.literal('hi') } });
const events = defineContract({
  tick: { params: v.object({ n: v.number() }) }
});

// Held-up check: the react entry imports and every hook renders on the
// server with no `window`, `BroadcastChannel` use, or effects.
it('every hook renders on the server with no DOM', async () => {
  expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
  const { useIwpc, useParent, usePeerState, useBus, useBusListener } =
    await import('../react');
  function App() {
    const iwpc = useIwpc();
    const { peer, state, error } = useParent(iwpc, { remote: parentApi });
    const s = usePeerState(peer);
    const bus = useBus(iwpc, 'ssr', events);
    useBusListener(bus, 'tick', () => {});
    return (
      <p>
        {iwpc === null ? 'null' : 'iwpc'}|{state}|{String(error)}|{String(s)}|
        {bus === null ? 'null' : 'bus'}
      </p>
    );
  }
  expect(renderToString(<App />)).toBe(
    '<p>null<!-- -->|<!-- -->connecting<!-- -->|<!-- -->null<!-- -->|<!-- -->undefined<!-- -->|<!-- -->null</p>'
  );
});
