<script lang="ts">
  import { tick } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import type { SharedAction, SharedBridge, SharedInventory, SharedItem, SharedStatus } from "../electron/shared-types";
  import { formatIpi } from "./format";

  const { item, kind, status, api, review, disabled }: {
    item: SharedItem; kind: SharedInventory; status: SharedStatus; api: SharedBridge;
    review: (action: SharedAction) => void; disabled: boolean;
  } = $props();
  const id = $props.id();
  const tokenId = $derived(item.tokenId);
  const listing = $derived(item.listing);
  const label = (address: string) => address === status.vault ? "This wallet" : address === status.card ? "This card" : address;
  let editor = $state<"list" | "transfer">();
  let form = $state<HTMLFormElement>();
  let open = $state(false);
  let page = $state(1);

  async function edit(action: "list" | "transfer") {
    editor = editor === action ? undefined : action;
    await tick();
    form?.querySelector("input")?.focus();
  }

  function submit(event: SubmitEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!form || !editor || disabled) return;
    const data = new FormData(form);
    const listingId = listing?.listingId ?? null;
    review(editor === "list"
      ? { kind: editor, tokenId, listingId, priceIpi: String(data.get("price")).trim(), expiresHeight: String(data.get("expiry")).trim() }
      : { kind: editor, tokenId, listingId, recipient: String(data.get("recipient")).trim() });
  }
</script>

{#if kind === "market" && listing}
  {#if listing.seller === status.vault || listing.seller === status.card}
    <p>Your listing</p>
  {:else}
    <Button class="button primary" data-command="buy" {disabled}
      onclick={() => listing && review({ kind: "buy", tokenId, listingId: listing.listingId, price: listing.price })}>Review purchase</Button>
  {/if}
{:else if kind === "digital"}
  <div class="shared-actions">
    {#if listing}
      <Button class="button" data-command="cancel" {disabled}
        onclick={() => listing && review({ kind: "cancel", tokenId, listingId: listing.listingId })}>Cancel sale</Button>
    {/if}
    <Button class="button" data-command="list" aria-expanded={editor === "list"} {disabled}
      onclick={() => edit("list")}>{listing ? "Edit price" : "Sell"}</Button>
    <Button class="button" data-command="transfer" aria-expanded={editor === "transfer"} {disabled}
      onclick={() => edit("transfer")}>Send</Button>
  </div>
  {#if editor}
    <form data-editor={editor} bind:this={form} onsubmit={submit}>
      {#if editor === "list"}
        <label for={id + "-price"}>Price (IPI)<Input id={id + "-price"} name="price" inputmode="decimal" placeholder="0.00" autocomplete="off" required /></label>
        <label for={id + "-expiry"}>Expiry block · current block {status.height}
          <Input id={id + "-expiry"} name="expiry" inputmode="numeric" pattern="[0-9]+" autocomplete="off" required /></label>
      {:else}
        <label for={id + "-recipient"}>Recipient address<Input id={id + "-recipient"} name="recipient" placeholder="ipi1…" autocomplete="off" spellcheck="false" required /></label>
      {/if}
      <Button type="submit" class="button primary" {disabled}>Review {editor === "list" ? "listing" : "transfer"}</Button>
    </form>
  {/if}
{/if}
<details class="item-history" bind:open ontoggle={event => { if (!event.currentTarget.open) page = 1; }}>
  <summary>Purchases and transfers</summary>
  <div>
    {#if open}
      {#await api.itemHistory(status.card, status.vault!, tokenId, page)}
        Checking indexed transactions…
      {:then result}
        {#each result.entries as entry}
          <div>
            <strong>{entry.price ? "Purchased for " + formatIpi(entry.price) : "Transferred"}</strong>
            · {new Date(entry.timestamp).toLocaleString()} · Block {entry.height}
            <p>From <code>{label(entry.sender)}</code></p>
            <p>To <code>{label(entry.recipient)}</code></p>
            <p>Transaction <code>{entry.txHash}</code></p>
          </div>
        {:else}
          <p>No indexed purchases or transfers on this page.</p>
        {/each}
        {#if page > 1 || result.more}
          <div class="nft-pages">
            <Button class="button" data-newer disabled={page === 1} onclick={() => page--}>Newer</Button>
            <Button class="button" data-older disabled={!result.more} onclick={() => page++}>Older</Button>
          </div>
        {/if}
      {:catch}
        Transaction index unavailable. Reopen to try again.
      {/await}
    {/if}
  </div>
</details>
