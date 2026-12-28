<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { RecoveryMode } from "../electron/transfer-types";

  const { owner, connected }: { owner: string; connected: boolean } = $props();
  const labels = {
    off: "Payment recovery is off",
    on: "Payment recovery is on · 30 days",
    blocked: "Payment recovery unavailable",
  };
  const bridge = window.ipiDesktop.payments;
  let mode = $state<RecoveryMode>();
  let error = $state(false);
  let expanded = $state(false);
  let confirming = $state(false);
  let pending = $state(false);
  let status = $state("");
  let button = $state<HTMLButtonElement | null>(null);
  let root: HTMLDivElement;

  onMount(() => {
    void bridge.recovery(owner).then(value => { mode = value; expanded = value === "blocked"; }).catch(() => { error = true; });
  });

  function cancel() {
    confirming = false;
    status = "";
    button?.focus();
  }

  async function change() {
    if (!connected || pending || !mode) return;
    if (mode !== "off" && !confirming) {
      status = "Delete saved transfers for this account? This cannot undo a payment. Save any hashes first.";
      confirming = true;
      return;
    }
    const enable = mode === "off";
    pending = true;
    try {
      mode = await bridge.setRecovery(owner, enable);
      status = enable ? "Encrypted recovery enabled." : "Saved data deleted. Current receipts remain in memory until you switch cards or quit.";
    } catch {
      if (!root?.isConnected) return;
      try { mode = await bridge.recovery(owner); } catch { /* Keep last known mode. */ }
      status = "Could not change recovery. Check the card and desktop keyring, then try again.";
    } finally { pending = confirming = false; }
  }
</script>

<div data-recovery bind:this={root}>
  {#if error}
    Could not read payment recovery settings.
  {:else if mode}
    <details class:blocked={mode === "blocked"} bind:open={expanded}>
      <summary>{labels[mode]}</summary>
      <div class="transfer-detail">
        <p data-warning>{mode === "blocked"
          ? "New IPI payments are blocked. Check the desktop keyring and restart Wallet before considering deletion."
          : mode === "off" ? "Copy your hashes before closing Wallet. Pending payments are only in memory." : ""}</p>
        <p>Keep this account’s pending {IPI_NETWORK_NAME} transfers encrypted on this computer.
          Wallet deletes each saved copy on resolution or 30 days after the attempt, whichever comes first.
          If closed, Wallet cleans up at next start.</p>
        <p>After restarting, connect the same card to check status without signing again.</p>
        <div class="inline-actions">
          <Button class="button secondary" variant={confirming ? "destructive" : "secondary"} bind:ref={button} disabled={!connected || pending} onclick={change}>
            {mode === "off" ? "Enable encrypted recovery" : confirming ? "Delete saved data" : "Turn off and delete…"}
          </Button>
          {#if confirming}<Button class="text-button" variant="ghost" disabled={pending} onclick={cancel}>Cancel</Button>{/if}
        </div>
        <p role="status">{connected ? status : "Reconnect the same card to change this setting."}</p>
      </div>
    </details>
  {/if}
</div>
