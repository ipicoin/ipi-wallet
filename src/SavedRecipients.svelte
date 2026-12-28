<script lang="ts">
  import { ChoiceField } from "rom-ui/controls";
  import type { Asset } from "../electron/wallet-types";

  const { owner, asset }: { owner: string; asset: Asset } = $props();

  async function recipients(owner: string, asset: Asset) {
    try {
      const rows = await window.ipiDesktop.payments.contacts(owner);
      return rows.filter(row => row.asset === asset);
    } catch { return []; }
  }

  let trigger = $state<HTMLButtonElement | null>(null);
  function choose(address: string | undefined) {
    const input = trigger?.form?.querySelector<HTMLInputElement>("#send-recipient");
    if (address && input?.isConnected && !input.readOnly && !input.disabled) {
      input.value = address;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
</script>

{#await recipients(owner, asset) then matches}
  {#if matches.length}
    <ChoiceField id="saved-recipient" bind:ref={trigger} label="Local address book" value=""
      placeholder="Choose a saved recipient"
      options={matches.map(row => ({ value: row.id, label: row.name + " · " + row.address.slice(-8) }))}
      onchange={id => choose(matches.find(row => row.id === id)?.address)} />
  {/if}
{/await}
