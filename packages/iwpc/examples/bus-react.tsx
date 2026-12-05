import { defineContract } from '@silurus/iwpc';
import { useBus, useBusListener, useIwpc } from '@silurus/iwpc/react';
import { useState } from 'react';
import * as v from 'valibot';

const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});

export function ThemeSync() {
  const iwpc = useIwpc();
  const bus = useBus(iwpc, 'app-events', events);
  const [theme, setTheme] = useState('light');
  useBusListener(bus, 'themeChanged', ({ theme }) => setTheme(theme));

  return (
    <button onClick={() => bus?.emit.themeChanged({ theme: 'dark' })}>
      {theme}
    </button>
  );
}
