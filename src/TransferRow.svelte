<script module lang="ts">
  const labels = {
    pending: "Unconfirmed",
    confirmed: "Confirmed",
    failed: "Failed on-chain",
    rejected: "Rejected",
  };
  const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
</script>

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { Button } from "rom-ui/controls";
  import { formatIpi } from "./format";

  const { transfer, open, focus, refreshBalance }: {
    transfer: CardTransfer; open: boolean; focus?: boolean; refreshBalance: () => void;
  } = $props();
  let checked = $state.raw<CardTransfer>();
  const row = $derived(checked ?? transfer);
  const time = $derived(new Date(row.createdAt));
  let checking = $state(false);
  let feedback = $state("");
  let summary: HTMLElement;

  onMount(() => { if (focus) summary.focus(); });

  async function copy() {
    try {
      await window.ipiDesktop.copyTransactionHash(row.sender, row.txHash);
      feedback = "Hash copied.";
    } catch {
      feedback = "Select the transaction hash to copy it manually.";
    }
  }

  async function check(event: MouseEvent) {
    if (checking || row.state !== "pending") return;
    const hadFocus = document.activeElement === event.currentTarget;
    checking = true;
    feedback = "";
    try {
      const updated = await window.ipiDesktop.recheckCardTransfer(row.sender, row.txHash);
      if (!summary?.isConnected) return;
      if (updated.sender !== row.sender || updated.txHash !== row.txHash) throw new Error("Transfer changed");
      if (updated.state === "pending") {
        feedback = "Still unconfirmed. Try checking again later.";
      } else {
        checked = updated;
        refreshBalance();
        await tick();
        if (hadFocus && document.activeElement === document.body) summary?.focus({ preventScroll: true });
      }
    } catch {
      feedback = "Could not check the transfer. Try again later.";
    } finally {
      checking = false;
    }
  }
</script>

<details class="transfer-row" {open}>
  <summary bind:this={summary}>
    <span class="transfer-target">To {row.recipient.slice(0, 8)}…{row.recipient.slice(-6)}</span>
    <strong>{formatIpi(row.amount)}</strong>
    <time datetime={time.toISOString()}>{timestamp.format(time)}</time>
    <span class="transfer-state {row.state}">{labels[row.state]}</span>
  </summary>
  <div class="transfer-detail">
    <p class="transfer-result">
      {#if row.state === "pending"}
        The network may have received this transfer. Check its status before sending again.
      {:else if row.state === "rejected"}
        Rejected before inclusion · Code {row.code}
      {:else}
        Block {row.height}{row.state === "failed" ? " · Code " + row.code : ""}
      {/if}
    </p>
    <dl>
      <dt>Recipient</dt><dd><code>{row.recipient}</code></dd>
      <dt>Reviewed fee</dt><dd>{formatIpi(row.fee)}</dd>
      <dt>Transaction hash</dt><dd><code>{row.txHash}</code></dd>
    </dl>
    <div class="transfer-buttons">
      {#if row.state === "pending"}
        <Button class="button secondary" variant="secondary" data-check disabled={checking} onclick={check}>{checking ? "Checking…" : "Check status"}</Button>
      {/if}
      <Button class="button secondary" variant="secondary" data-copy onclick={copy}>Copy hash</Button>
    </div>
    <div class="transfer-feedback" role="status">{feedback}</div>
  </div>
</details>
