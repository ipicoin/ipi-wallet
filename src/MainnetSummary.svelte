<script lang="ts">
  import type { mainnetReview } from "./payments";

  const { summary }: { summary: ReturnType<typeof mainnetReview> } = $props();
  const review = $derived(summary.review);
  const estimate = $derived(summary.coin?.id === "tron");
</script>

<h3>Review {summary.symbol} transfer</h3>
<div class="review">
  <span>Network</span><strong>{summary.name}</strong>
  {#if summary.contract}<span>Token contract</span><strong>{summary.contract}</strong>{/if}
  <span>From</span><strong>{review.sender}</strong>
  <span>Recipient</span><strong>{review.recipient}</strong>
  {#if summary.coin}
    <span>Card profile</span><strong>{summary.coin.profile === "ethereum" ? "Ethereum" : "Bitcoin"}</strong>
    {#if summary.coin.id === "xrp"}
      <span>Destination tag</span><strong>{review.coin?.tag ?? "None"}</strong>
    {/if}
    {#if summary.coin.cosmosChain}
      <span>Public memo</span><strong class="public-memo">{review.coin?.memo === undefined ? "No memo" : JSON.stringify(review.coin.memo)}</strong>
    {/if}
  {/if}
  <span>Amount</span><strong>{summary.amount}</strong>
  <span>{estimate ? "Estimated fee" : "Maximum fee"}</span><strong>{summary.fee}</strong>
  <span>{estimate ? "Estimated total" : summary.contract ? "Native debit up to" : "Total up to"}</span><strong>{summary.total}</strong>
</div>
{#each review.details as line}<p>{line}</p>{/each}
