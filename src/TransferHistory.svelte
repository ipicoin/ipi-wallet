<script lang="ts">
  import { Button, Textarea } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { TransferLookup } from "../electron/transfer-types";
  import { outgoing, hasOlder } from "./card-transfers";
  import Incoming from "./Incoming.svelte";
  import Recovery from "./Recovery.svelte";
  import TransferResult from "./TransferResult.svelte";
  import TransferRow from "./TransferRow.svelte";

  const { owner, connected }: { owner: string; connected: boolean } = $props();
  let section: HTMLElement;
  let revision = 0;
  let page = $state(0);
  let rows = $state.raw<CardTransfer[] | null>();
  let more = $state(false);
  let loading = $state(false);
  let focus = $state<string>();
  let refreshBalance = $state.raw<() => void>(() => {});

  let input = $state<HTMLTextAreaElement | null>(null);
  let hash = $state("");
  let result = $state.raw<TransferLookup>();
  let message = $state("");
  let checking = $state(false);
  let lookupId = 0;

  async function load(target: number, latest?: CardTransfer) {
    const id = ++revision;
    const active = () => section?.isConnected && id === revision;
    page = target;
    focus = latest?.txHash;
    rows = undefined;
    loading = true;
    try {
      const entries = await outgoing(owner, target, latest);
      if (!active()) return;
      rows = entries;
      const older = entries.length === 20 && await hasOlder(owner, target);
      if (active()) more = older;
    } catch {
      if (active()) {
        rows = null;
        more = false;
      }
    } finally {
      if (active()) loading = false;
    }
  }

  function clearLookup() {
    lookupId++;
    checking = false;
    result = undefined;
    message = "";
  }

  async function inspect(event: SubmitEvent) {
    event.preventDefault();
    if (checking) return;
    const value = hash.trim().toUpperCase();
    if (!/^[0-9A-F]{64}$/.test(value)) {
      message = "Enter all 64 hexadecimal characters of the transaction hash.";
      input?.focus();
      return;
    }
    const id = ++lookupId;
    const valid = () => section?.isConnected && id === lookupId;
    checking = true;
    message = "";
    result = undefined;
    try {
      const response = await window.ipiDesktop.inspectTransfer(owner, value);
      if (!valid()) return;
      if (response.txHash !== value) throw new Error("Unexpected transaction hash");
      result = response;
      if (response.height && (response.match === "verified" || response.match === "hash")) {
        void load(page);
        refreshBalance();
      }
    } catch {
      if (valid()) message = "Status unknown. Check the hash and try again later.";
    } finally {
      if (valid()) checking = false;
    }
  }

  export function showTransfers(sender: string, refresh: () => void, latest?: CardTransfer) {
    if (sender !== owner) return;
    refreshBalance = refresh;
    hash = "";
    clearLookup();
    return load(0, latest);
  }
</script>

<section class="transfer-history" id="transfer-history" aria-labelledby="history-heading" bind:this={section}>
  <h2 id="history-heading">Recent transfers</h2>
  <p>Outgoing IPI transfers from this card · {IPI_NETWORK_NAME}</p>
  <Recovery {owner} {connected} />
  <details id="transfer-lookup"><summary>Look up a transaction by hash</summary>
    <form class="transfer-detail" onsubmit={inspect}>
      <label for="transfer-hash">IPI transaction hash<Textarea id="transfer-hash" rows={2} autocomplete="off" spellcheck="false"
        placeholder="64 hexadecimal characters" bind:value={hash} bind:ref={input} oninput={clearLookup} /></label>
      <div class="inline-actions"><Button type="submit" class="button secondary" variant="secondary" disabled={checking}>Check hash</Button>Read only</div>
      <div role="status" aria-live="polite">
        {#if checking}
          Checking {IPI_NETWORK_NAME}…
        {:else if result}
          <TransferResult {result} />
        {:else}
          {message}
        {/if}
      </div>
      <p>A hash alone cannot verify a purchase.</p>
    </form>
  </details>
  <nav class="inline-actions" data-pages aria-label="Outgoing transfers" hidden={!page && !more}>
    <Button class="button secondary" variant="secondary" data-newer disabled={loading || !page} onclick={() => load(page - 1)}>Newer</Button>
    <span role="status">Page {page + 1}</span>
    <Button class="button secondary" variant="secondary" data-older disabled={loading || !more} onclick={() => load(page + 1)}>Older</Button>
  </nav>
  <div class="transfer-list" data-outgoing>
    {#if rows === undefined}
      Loading transfers…
    {:else if rows === null}
      Could not load transfers. <Button class="text-button" variant="ghost" onclick={() => load(page)}>Try again</Button>
    {:else}
      {#each rows as transfer, index (transfer)}
        <TransferRow {transfer} {refreshBalance} focus={focus === transfer.txHash}
          open={focus ? focus === transfer.txHash : index === 0 && transfer.state === "pending"} />
      {:else}
        No outgoing transfers available.
      {/each}
    {/if}
  </div>
  <Incoming {owner} />
</section>
