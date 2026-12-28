<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "rom-ui/controls";
  import type { SharedBridge, SharedStatus } from "../electron/shared-types";
  import { formatIpi } from "./format";
  import Incoming from "./Incoming.svelte";
  import { detectImports } from "./shared-items";

  const { api, status }: { api: SharedBridge; status: SharedStatus } = $props();
  const labels: Record<string, string> = {
    instantiate: "Wallet created", invite_card: "Card invited", accept_invitation: "Invitation accepted",
    cancel_invitation: "Invitation canceled", remove_card: "Card removed", transfer: "IPI sent",
    buy: "NFT purchased", list: "NFT listed", cancel: "Listing canceled", transfer_nft: "NFT sent", transfer_physical: "Physical NFT sent",
  };
  let imports = $state.raw<Awaited<ReturnType<typeof detectImports>>>();
  let result = $state.raw<Awaited<ReturnType<SharedBridge["history"]>> | null>();
  let cursors = $state.raw<string[]>([]);
  let request = 0;
  let checking = 0;

  async function history(trail: string[], idle?: () => boolean) {
    const id = ++request;
    if (!idle) {
      cursors = trail;
      result = undefined;
    }
    const page = await api.history(status.card, status.vault!, trail.at(-1)).catch(() => null);
    if (request === id && (!idle || idle())) result = page;
  }

  export async function refresh(idle?: () => boolean) {
    if (idle && (!imports || result === undefined)) return;
    const id = ++checking;
    const loadImports = detectImports(api, status).then(value => {
      if (checking === id && (!idle || idle())) imports = value;
    });
    await Promise.all([history([], idle), loadImports]);
  }

  onMount(() => { void refresh(); });
</script>

<div data-imports>
  {#if imports?.found.length}
    <div class="shared-warning">This card holds NFTs outside the wallet. Review which items to move into shared ownership.
      <div class="shared-actions">
        {#each imports.found as {source, count}}
          <Button class="button" data-go="nfts" data-source={source}>Review {source === "personal" ? "digital" : "physical"} items ({count})</Button>
        {/each}
      </div>
    </div>
  {:else if imports?.unavailable}
    Could not check the card for earlier NFTs. Try again in My NFTs.
  {/if}
</div>
<section class="form-panel">
  <h2>Wallet activity</h2>
  <p>Successful wallet actions only. Direct deposits and proceeds from sales change the balance without adding an entry here.</p>
  <div data-history role="status" data-paged={cursors.length ? "" : undefined}>
    {#if result === undefined}
      Loading activity…
    {:else if result === null}
      Wallet activity unavailable. Refresh to try again.
    {:else}
      {@const { entries, next } = result}
      {#if entries.length}
        <ul class="shared-rows">
          {#each entries as row}
            <li>
              <div>
                <strong>{Object.hasOwn(labels, row.action) ? labels[row.action] : row.action.replaceAll("_", " ")}</strong>
                {#if row.tokenId}<code>{row.tokenId}</code>{/if}
                <details><summary>Block {row.height}</summary>
                  <div>Controller <code>{row.controller}</code></div>
                  {#if row.address}<div>Address <code>{row.address}</code></div>{/if}
                  <div>Record <code>{row.id}</code></div>
                </details>
              </div>
              {#if row.amount !== null}<strong>{formatIpi(row.amount)}</strong>{/if}
            </li>
          {/each}
        </ul>
      {:else}
        No wallet activity on this page.
      {/if}
      {#if cursors.length || next}
        <div class="nft-pages">
          <Button class="button" data-prev disabled={!cursors.length} onclick={() => history(cursors.slice(0, -1))}>Newer</Button>
          <Button class="button" data-next disabled={!next} onclick={() => next && history([...cursors, next])}>Older</Button>
        </div>
      {/if}
    {/if}
  </div>
  {#if Boolean(api.incoming) && status.vault}
    <Incoming owner={status.vault} shared={{ digital: status.digital, load: page => api.incoming(status.card, status.vault!, page) }} />
  {/if}
</section>
