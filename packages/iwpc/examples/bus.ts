import { createIwpc, defineContract } from '@silurus/iwpc';
import * as v from 'valibot';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

const iwpc = createIwpc(window);

// Every same-origin window that opens 'app-events' sees the notifications.
const bus = iwpc.bus('app-events', events);

bus.emit.themeChanged({ theme: 'dark' });
const off = bus.on.themeChanged(({ theme }) => {
  document.documentElement.dataset['theme'] = theme;
});

// Later:
off();
bus.close();
