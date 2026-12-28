<script lang="ts">
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { TransferLookup } from "../electron/transfer-types";

  const { result }: { result: TransferLookup } = $props();
  const review = {
    none: "No signed transfer with this hash is available for this card. This result cannot confirm your payment.",
    hash: "The hash matches a signed transfer. Transfer details could not be compared.",
    verified: "Sender, recipient, amount and fee match the signed transfer.",
    mismatch: "The indexed details conflict with the signed transfer. Verify the original request before sending again.",
  };
</script>

<dl>
  <dt>{IPI_NETWORK_NAME}</dt>
  <dd>
    {#if result.height === null || result.code === null}
      Status unknown. The index may be delayed. Check again before sending.
    {:else}
      {result.code === 0 ? "Executed" : "Failed"} in block {result.height} · Code {result.code}
    {/if}
  </dd>
  <dt>Card review</dt><dd class:mismatch={result.match === "mismatch"}>{review[result.match]}</dd>
</dl>
