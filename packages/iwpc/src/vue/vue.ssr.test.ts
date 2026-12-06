// @vitest-environment node
import { expect, it } from 'vitest';
import { createSSRApp, defineComponent, effectScope, h } from 'vue';
import { renderToString } from 'vue/server-renderer';

import { events, fakePeer, parentApi } from '../test-helpers/binding';

// The vue entry imports, and every composable runs, with no `window` and no
// `BroadcastChannel` use.
it('every composable runs on a server with no DOM', async () => {
  expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');
  const { useIwpc, useParent, usePeerState, useBus, useBusListener } =
    await import('.');
  const fake = fakePeer('connected');
  const App = defineComponent({
    setup() {
      const iwpc = useIwpc();
      const { peer, state, error } = useParent(iwpc, { remote: parentApi });
      const own = usePeerState(peer);
      const given = usePeerState(fake.peer);
      const bus = useBus(iwpc, 'ssr', events);
      useBusListener(bus, 'tick', () => {});
      return () =>
        h(
          'p',
          [
            iwpc.value === null ? 'null' : 'iwpc',
            state.value,
            String(error.value),
            String(own.value),
            String(given.value),
            bus.value === null ? 'null' : 'bus'
          ].join('|')
        );
    }
  });
  await expect(renderToString(createSSRApp(App))).resolves.toBe(
    '<p>null|connecting|null|undefined|undefined|null</p>'
  );
  // Nothing subscribed to the peer that was passed in.
  expect(fake.listeners.size).toBe(0);
});

it('in a detached scope with no DOM, useIwpc stays null', async () => {
  const { useIwpc } = await import('.');
  const scope = effectScope();
  expect(scope.run(() => useIwpc())?.value).toBeNull();
  scope.stop();
});
