<script lang="ts">
  import { onMount } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import { icon } from "./icons";
  import type { ViewName } from "./main";

  const { navItems, shared, navigate }: {
    navItems: Array<{ id: ViewName; label: string }>;
    shared: boolean;
    navigate: (id: ViewName) => void;
  } = $props();
  const passwords = [
    ["initialize-password", "Card Password"],
    ["initialize-password-repeat", "Repeat Card Password"],
    ["initialize-recovery-password", "Recovery Password"],
    ["initialize-recovery-password-repeat", "Repeat Recovery Password"],
  ];

  const controls = window.ipiDesktop.windowControls;
  let state = $state({ maximized: false, fullScreen: false });
  const restore = $derived(state.maximized || state.fullScreen);
  const title = $derived(state.fullScreen ? "Exit full screen" : restore ? "Restore" : "Maximize");
  onMount(() => {
    if (!controls) return;
    // Window-manager events can arrive before the first IPC reply.
    let received = false;
    const remove = controls.onStateChanged(value => {
      received = true;
      state = value;
    });
    void controls.getState().then(value => { if (!received) state = value; });
    window.addEventListener("pagehide", remove, { once: true });
    return () => {
      window.removeEventListener("pagehide", remove);
      remove();
    };
  });
</script>

<div class="shell">
  <header class="topbar">
    <div class="brand">
      <img src="./ipi-wallet.png" width="38" height="38" alt="" draggable="false">
      IPI Wallet
    </div>
    <div class="window-drag">
      <div class="card-indicator">{@html icon("hardware")}<span id="card-status" role="status">Checking card</span></div>
    </div>
    <div class="top-actions">
      <Button variant="ghost" size="icon" class="tool" id="refresh" title="Refresh network" aria-label="Refresh network">{@html icon("refresh")}</Button>
      <Button variant="ghost" size="icon" class="tool" id="theme-toggle" title="Change appearance" aria-label="Change appearance">
        {@html icon("sun")}{@html icon("moon")}
      </Button>
    </div>
    {#if controls}
      <div class="window-controls" role="group" aria-label="Window controls">
        <Button size="icon" variant="ghost" data-window-action="minimize" onclick={() => controls.minimize()} title="Minimize" aria-label="Minimize">{@html icon("minimize")}</Button>
        <Button size="icon" variant="ghost" data-window-action="maximize" onclick={() => controls.toggleMaximize()} {title} aria-label={title}>
          {@html icon(restore ? "restore" : "maximize")}
        </Button>
        <Button size="icon" variant="ghost" data-window-action="close" onclick={() => controls.close()} title="Close window" aria-label="Close window">{@html icon("close")}</Button>
      </div>
    {/if}
  </header>
  <aside class="sidebar">
    <nav aria-label="Wallet">
      {#each navItems as {id, label}}
        {#if id === "contacts" || id === "hardware"}<hr>{/if}
        <Button variant="ghost" class={["nav-item", id === "overview" && "active"]} data-view={id} onclick={() => navigate(id)}>{@html icon(id)}{label}</Button>
      {/each}
    </nav>
    <footer>
      <div class="network-card">
        {#if shared}
          <div>{@html icon("vault")} {IPI_NETWORK_NAME}</div>
          <small>Shared wallet · V2</small>
        {:else}
          <div><i class="live-dot" id="network-dot"></i><span id="network-label">Checking network</span></div>
          <small>{IPI_NETWORK_NAME}</small>
        {/if}
      </div>
      <Button id="logout" variant="ghost" hidden>{@html icon("send-vault")} Log out</Button>
    </footer>
  </aside>
  <main class="workspace">
    <section class="content" aria-labelledby="page-title">
      <div class="page-heading"><h1 id="page-title">Your wallet</h1><p id="page-description"></p></div>
      <div id="view-root"></div>
    </section>
  </main>
</div>

<!-- Initialization keeps its host-owned modal cancellation and native form reset. -->
<dialog id="account-dialog" aria-labelledby="dialog-title">
  <form method="dialog" id="account-form">
    <Button class="dialog-close" variant="ghost" size="icon" id="dialog-close" aria-label="Close">{@html icon("close")}</Button>
    <span class="tag">ONE PASSWORD · THREE KEYS</span>
    <h2 id="dialog-title">Initialize secure IPI Card</h2>
    <p id="dialog-copy">One Card Password and one Recovery Password protect all three isolated card profiles.</p>
    {#each passwords as [id, label]}
      <label for={id}>{label}<Input {id} type="password" minlength={10} maxlength={128} autocomplete="new-password" required /></label>
    {/each}
    <div class="notice warning"><span>!</span><div><strong>Keep the Recovery Password offline</strong><p>Each password has 10 attempts per isolated profile. Recovery resets only card access; private keys never leave the card.</p></div></div>
    <div id="resume-confirmation" hidden>
      <label><Input id="original-recovery" type="checkbox" /> I entered the original Recovery Password for the remaining profiles.</label>
    </div>
    <div class="dialog-error" id="dialog-error" role="alert"></div>
    <Button type="submit" class="button primary wide" id="dialog-submit" value="default">Initialize all profiles</Button>
  </form>
</dialog>
