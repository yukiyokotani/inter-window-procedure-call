<script>
  import { onMount } from 'svelte';

  import { onBus } from '..';

  /** @type {{ stores: import('./stores').AppStores, received?: number[] }} */
  let { stores, received = [] } = $props();
  // The stores are fixed for the life of the component.
  // svelte-ignore state_referenced_locally
  const { iwpc, parent, bus, childState } = stores;

  onMount(() => onBus(bus, 'tick', ({ n }) => received.push(n)));
</script>

<p data-testid="iwpc">{$iwpc === null ? 'null' : 'iwpc'}</p>
<p data-testid="parent">{$parent.state}|{$parent.peer === null ? 'null' : 'peer'}|{$parent.error === null ? 'null' : $parent.error.name}</p>
<p data-testid="bus">{$bus === null ? 'null' : 'bus'}</p>
<p data-testid="child">{String($childState)}</p>
