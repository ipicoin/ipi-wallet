<script lang="ts">
  import type { mainnetReceipt } from "./payments";

  const { receipt }: { receipt: ReturnType<typeof mainnetReceipt> } = $props();
  const row = $derived(receipt.row);
</script>

<article class="payment-result">
  <strong>{row.state === "submitted" ? "Submitted · Awaiting confirmation" : "Submission uncertain"}</strong>
  <p>{receipt.name}</p>
  {#if receipt.coin?.id === "xrp"}<p>Destination tag · {row.coin?.tag ?? "None"}</p>{/if}
  {#if row.coin?.memo}<p>Public memo <code class="public-memo">{JSON.stringify(row.coin.memo)}</code></p>{/if}
  {#if receipt.contract}<p>Token contract <code>{receipt.contract}</code></p>{/if}
  <p>{receipt.amount} to <code>{row.recipient}</code></p>
  <code>{row.txHash}</code><p>Save this ID and check it independently before sending again.</p>
</article>
