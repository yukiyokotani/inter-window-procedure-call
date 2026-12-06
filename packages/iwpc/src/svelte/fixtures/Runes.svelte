<script>
  import { fromStore } from 'svelte/store';

  /** @type {{ stores: import('./stores').AppStores }} */
  let { stores } = $props();
  // Runes mode without `$store`: `fromStore` gives an object with `.current`.
  // svelte-ignore state_referenced_locally
  const iwpc = fromStore(stores.iwpc);
  // svelte-ignore state_referenced_locally
  const childState = fromStore(stores.childState);
  let label = $derived(`${iwpc.current === null ? 'null' : 'iwpc'}|${childState.current}`);
</script>

<p data-testid="runes">{label}</p>
