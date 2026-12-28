<script lang="ts">
  import { Button } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { IncomingPage } from "../electron/wallet-types";
  import { formatIpi } from "./format";

  const { owner, shared }: {
    owner: string;
    shared?: { digital: string; load(page: number): Promise<IncomingPage> };
  } = $props();

  let page = $state(1);
  let request = $state.raw<Promise<IncomingPage>>();

  async function incoming(target: number) {
    return shared ? shared.load(target) : window.ipiDesktop.payments.incoming(owner, target);
  }

  function load(target: number) {
    page = target;
    request = incoming(target);
  }
</script>

<details id="incoming-payments" ontoggle={event => {
  if (event.currentTarget.open && !request) load(1);
}}>
  <summary>{shared ? "Incoming IPI" : `Incoming payments · ${IPI_NETWORK_NAME}`}</summary>
  {#if shared}<p>Indexed transfers to this wallet, including proceeds from sales. The index may lag behind the balance.</p>{/if}
  <div data-incoming class:transfer-list={!shared} role="status" aria-live="polite">
    {#if request}
      {#await request}
        Looking up {shared ? "wallet " : ""}transfers on {IPI_NETWORK_NAME}…
      {:then result}
        {#each result.payments as row}
          <details class="transfer-row">
            <summary>
              <span class="transfer-target">{row.sender === shared?.digital ? "From IPI Digital" : `From ${row.sender.slice(0, 8)}…${row.sender.slice(-6)}`}</span>
              <strong>+{formatIpi(row.amount)}</strong>
              <time datetime={row.timestamp}>{new Date(row.timestamp).toLocaleString()}</time>
              <span class="transfer-state confirmed">Received</span>
            </summary>
            <div class="transfer-detail">
              <dl>
                <dt>Sender</dt><dd><code>{row.sender}</code></dd>
                <dt>Block</dt><dd>{row.height}</dd>
                <dt>Transaction hash</dt><dd><code>{row.txHash}</code></dd>
              </dl>
            </div>
          </details>
        {:else}
          No incoming IPI transfers on this page.
        {/each}
        <div class="inline-actions">
          {#if page > 1}<Button class="button secondary" variant="secondary" onclick={() => load(page - 1)}>Newer</Button>{/if}
          <Button class="button secondary" variant="secondary" onclick={() => load(1)}>Refresh</Button>
          {#if result.more}<Button class="button secondary" variant="secondary" onclick={() => load(page + 1)}>Older</Button>{/if}
        </div>
      {:catch}
        <p>Transfer index unavailable. Your balance is queried separately.</p>
        <Button class="button secondary" variant="secondary" onclick={() => load(page)}>Try again</Button>
      {/await}
    {/if}
  </div>
</details>
