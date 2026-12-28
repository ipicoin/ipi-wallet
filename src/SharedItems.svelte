<script lang="ts">
  import { onMount } from "svelte";
  import { Button, Checkbox, Textarea } from "rom-ui/controls";
  import type { SharedAction, SharedBridge, SharedInventory, SharedItem, SharedPage, SharedStatus } from "../electron/shared-types";
  import { formatIpi } from "./format";
  import { icon } from "./icons";
  import { filters, inventoryPage, origin, tabs, type Filter } from "./shared-items";
  import SharedItemActions from "./SharedItemActions.svelte";

  const { api, status, initial = "digital", review, disabled }: {
    api: SharedBridge; status: SharedStatus; initial?: SharedInventory;
    review: (action: SharedAction) => void; disabled: boolean;
  } = $props();

  const available = $derived<SharedInventory[]>(status.physical
    ? ["digital", "market", "personal", "physical", "personalPhysical"] : ["digital", "market", "personal"]);
  const activeFilters = $state<Record<"digital" | "personal", Filter>>({ digital: "All", personal: "All" });
  let root: HTMLDivElement;
  let pane: HTMLElement;
  let request = 0;
  let kind = $state<SharedInventory>("digital");
  let cursors = $state.raw<string[]>([]);
  let result = $state.raw<SharedPage | null>();
  let selected = $state<string[]>([]);
  let message = $state("");
  const physical = $derived(kind === "physical" || kind === "personalPhysical");
  const fromCard = $derived(kind === "personal" || kind === "personalPhysical");
  const filterable = $derived(kind === "digital" || kind === "personal");
  const filter = $derived(kind === "digital" || kind === "personal" ? activeFilters[kind] : "All");

  async function load(source: SharedInventory, trail: string[] = [], refresh = false) {
    const id = ++request;
    const current = () => id === request && pane?.isConnected && (!refresh ||
      (document.visibilityState === "visible" && !pane.querySelector("[data-editor], [aria-checked=true], textarea, details[open], :focus") && !pane.closest("[inert]")));
    if (!refresh) {
      kind = source;
      cursors = trail;
      result = undefined;
      selected = [];
      message = "";
    }
    try {
      const page = await inventoryPage(api, status, source, trail.at(-1), filter, current);
      if (page && current()) result = page;
    } catch {
      if (current()) result = null;
    }
  }

  function selectFilter(value: Filter) {
    if (kind !== "digital" && kind !== "personal") return;
    activeFilters[kind] = value;
    void load(kind);
  }

  function transfer(event: SubmitEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (!disabled) review({ kind: "physical", message: message.trim() });
  }

  onMount(() => {
    const sync = () => { if (!cursors.length && result) void load(kind, [], true); };
    root.addEventListener("shared-sync-items", sync);
    void load(available.includes(initial) ? initial : "digital");
    return () => root.removeEventListener("shared-sync-items", sync);
  });
</script>

{#snippet token(item: SharedItem)}
  {@const { listing, tokenId, purchase, acquisition } = item}
  {@const label = filterable ? origin(item) : null}
  <div class="shared-token">
    {@html icon("nfts")}<div><code>{tokenId}</code>
      {#if label}<span class="tag" class:green={label === "Purchased"} class:muted={label === "Unknown"}>{label}</span>{/if}
      {#if acquisition}<p>{acquisition.price ? formatIpi(acquisition.price) + " · " : ""}{new Date(acquisition.timestamp).toLocaleDateString()} · Block {acquisition.height}</p>{/if}
      {#if purchase && label !== "Purchased"}<p>Last wallet purchase · {formatIpi(purchase.price)} · Block {purchase.height}</p>{/if}
      {#if listing}<p>Listing #{listing.listingId} · {formatIpi(listing.price)} · Expires at block {listing.expiresHeight}</p>{/if}
      {#if kind === "market" && listing}<p>Seller <code>{listing.seller}</code></p>{/if}
    </div>
  </div>
{/snippet}

<div data-nft-root bind:this={root}>
  <div class="shared-tabs" role="group" aria-label="NFT inventory">
    {#each available as source}
      <Button class="button" data-kind={source} aria-pressed={kind === source} onclick={() => load(source)}>{tabs[source]}</Button>
    {/each}
  </div>
  <div class="inventory-filter" role="group" aria-label="Filter digital holdings" hidden={!filterable}>
    {#each filters as value}
      <!-- V2 has no mint operation. A personal minter can still hold its own items. -->
      <Button variant="ghost" size="sm" data-filter={value} hidden={value === "Created" && kind !== "personal"}
        aria-pressed={filter === value} onclick={() => selectFilter(value)}>{value}</Button>
    {/each}
  </div>
  <section class="form-panel" aria-live="polite" data-paged={cursors.length ? "" : undefined} bind:this={pane}>
    {#if result === undefined}
      Checking the collection…
    {:else if result === null}
      Could not verify these NFTs. Refresh or choose another collection.
    {:else}
      {@const { items, next } = result}
      <h2>{kind === "market" ? "Available listings" : fromCard ? "Owned by this card" : "Owned by the wallet"}</h2>
      <details class="shared-identity" open={physical}><summary>Collection and wallet addresses</summary>
        <p>Collection <code>{physical ? status.physical : status.digital}</code></p>
        <p>Wallet <code>{status.vault}</code></p>
      </details>
      {#if filterable}<p>Labels show the latest indexed acquisition. Missing or delayed history can leave the origin unknown.</p>{/if}
      {#if kind === "personal" && items.length}
        <p class="shared-warning">Select up to eight NFTs to move into the wallet. Every active card will have access. Moving a token cancels its listing and clears its individual approvals.</p>
      {/if}
      {#if items.length}
        <ul class="shared-rows shared-items">
          {#each items as item (item)}
            <li>
              {#if kind === "personal"}
                <label class="shared-pick">
                  <Checkbox checked={selected.includes(item.tokenId)} aria-label={item.tokenId}
                    onCheckedChange={checked => {
                      selected = checked ? [...selected, item.tokenId] : selected.filter(id => id !== item.tokenId);
                    }} />
                  {@render token(item)}
                </label>
              {:else}
                {@render token(item)}
              {/if}
              {#if !physical}<SharedItemActions {api} {item} {kind} {status} {review} {disabled} />{/if}
            </li>
          {/each}
        </ul>
        {#if kind === "personal"}
          <Button class="button primary" data-command="migrate" disabled={disabled || selected.length < 1 || selected.length > 8}
            onclick={() => review({ kind: "migrate", tokenIds: [...selected] })}>Review move{selected.length ? " (" + selected.length + ")" : ""}</Button>
        {:else if physical}
          <form data-physical onsubmit={transfer}>
            <h3>{fromCard ? "Move an item into this wallet" : "Send an item from this wallet"}</h3>
            <p>Scan the chip in NFT Pokédex and prepare a transfer to {fromCard ? "the wallet address above" : "the recipient"}. Paste the exported transfer_nft message, then verify the item and recipient.</p>
            <label for="physical-message">Transfer message (JSON)<Textarea id="physical-message" name="message" rows={4} required autocomplete="off" spellcheck="false" bind:value={message} /></label>
            <Button class="button primary" type="submit" {disabled}>Review physical transfer</Button>
          </form>
        {/if}
      {:else}
        <p>{next || cursors.length ? "No matching items on this page." : filter !== "All" ? "No items match this filter." : kind === "market" ? "No active listings." : fromCard ? "No items to move from this card." : "This wallet holds no items in the collection."}</p>
      {/if}
      {#if next || cursors.length}
        <div class="nft-pages">
          <Button class="button" data-prev disabled={!cursors.length} onclick={() => load(kind, cursors.slice(0, -1))}>Previous</Button>
          <span>Page {cursors.length + 1}</span>
          <Button class="button" data-next disabled={!next} onclick={() => next && load(kind, [...cursors, next])}>Next</Button>
        </div>
      {/if}
    {/if}
  </section>
</div>
