<script lang="ts">
  import { Button } from "rom-ui/controls";
  import type { NftPage } from "../electron/evm-types";
  import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";
  import { icon } from "./icons";
  import "./nfts.css";

  const { owner }: { owner: string | null } = $props();
  let cursors = $state.raw<string[]>([]);

  async function inventory(address: string, cursor?: string) {
    const page = await window.ipiDesktop.assets.nfts(address, cursor);
    if (page && (page.owner !== address || page.chainId !== IPI_CHAIN_ID)) throw new Error("Account or network changed");
    return page;
  }
</script>

{#snippet header(address: string, page?: NftPage | null, loading = false)}
  <div class="nft-header">
    <div class="nft-heading"><h3>IPI Digital</h3><span class="tag">IPID</span>
      <Button class="button" data-refresh disabled={loading} onclick={() => cursors = []}>{@html icon("refresh")}Refresh</Button>
    </div>
    <dl>
      <dt>Owner</dt><dd><code>{address}</code></dd>
      {#if page}
        <dt>Collection</dt><dd><code>{page.collection}</code></dd>
        <dt>Network</dt><dd>{IPI_NETWORK_NAME} · <code>{page.chainId}</code></dd>
      {/if}
    </dl>
  </div>
{/snippet}

<section class="nfts" aria-label="Digital collectibles" aria-live="polite">
  {#if !owner}
    <div class="empty-state"><strong>No IPI account</strong><p>Connect an initialized IPI Card to see your NFTs.</p></div>
  {:else}
    {#await inventory(owner, cursors.at(-1))}
      {@render header(owner, undefined, true)}
      <div class="nft-results">Checking the collection and ownership…</div>
    {:then page}
      {@render header(owner, page)}
      <div class="nft-results">
        {#if !page}
          NFT viewing is off. Configure the IPI Digital collection and restart Wallet.
        {:else}
          {@const next = page.next}
          {#if page.tokens.length}
            <ul class="nft-list">
              {#each page.tokens as id}
                <li>{@html icon("nfts")}<div><span>Token ID</span><code>{id}</code></div></li>
              {/each}
            </ul>
          {:else}
            <div class="empty-state">
              <strong>{cursors.length ? "No more NFTs on this page." : "This address has no NFTs in IPI Digital yet."}</strong>
              <p>After a purchase or transfer, refresh to check ownership again.</p>
            </div>
          {/if}
          {#if next || cursors.length}
            <div class="nft-pages">
              <Button class="button" data-previous disabled={!cursors.length} onclick={() => cursors = cursors.slice(0, -1)}>Previous</Button>
              <span>Page {cursors.length + 1}</span>
              <Button class="button" data-next disabled={!next} onclick={() => { if (next) cursors = [...cursors, next]; }}>Next</Button>
            </div>
          {/if}
        {/if}
      </div>
    {:catch}
      {@render header(owner)}
      <div class="nft-results"><p role="alert">Could not verify the collection or ownership. Check your connection and collection settings, then refresh.</p></div>
    {/await}
  {/if}
</section>
