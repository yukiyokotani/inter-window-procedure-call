import { defineContract, implement } from '@silurus/iwpc';
import { busStore, iwpcStore, onBus, parentStore } from '@silurus/iwpc/svelte';
import { writable } from 'svelte/store';
import * as v from 'valibot';

import { childApi, parentApi } from './contract';

// The child page's stores, in a module. Creating them does nothing: the
// instance exists while a component (or anything else) subscribes.
export const lastLine = writable('');

export const iwpc = iwpcStore({
  serve: implement(childApi, {
    greet: ({ name }) => {
      lastLine.set(`greeted ${name}`);
      return `Hello, ${name}!`;
    }
  })
});

// { peer, state, error }; subscribing to it keeps `iwpc` alive.
export const parent = parentStore(iwpc, { remote: parentApi });

// A bus shared by every same-origin window that opens 'app-events'.
const events = defineContract({
  themeChanged: { params: v.object({ theme: v.picklist(['light', 'dark']) }) }
});
export const theme = writable<'light' | 'dark'>('light');
export const bus = busStore(iwpc, 'app-events', events);

// In a component: onMount(listenToTheme). It returns the unsubscribe.
export const listenToTheme = () =>
  onBus(bus, 'themeChanged', (params) => theme.set(params.theme));
