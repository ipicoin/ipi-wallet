<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { Button, ChoiceField, Input } from "rom-ui/controls";
  import QRCode from "qrcode";
  import type { NativeAddresses } from "../electron/native-coins";
  import type { SolanaToken } from "../electron/evm-types";
  import { selector, type Selection } from "./payments";
  import { paymentError } from "./recipients";
  import { formatUnits } from "./format";
  import type { PortfolioEntry } from "./portfolio-accounts";
  import { bitcoin, currency, key, nativeFor, readAsset, tokensFor, type Choice, type Snapshot, type PortfolioActions } from "./assets";

  const props: PortfolioActions & {
    choice: Choice; addresses: NativeAddresses; changeCurrency: (value: string) => void; remember: (row: Snapshot) => void;
    transfer: (profile: ChainAccountStatus, address: string, asset?: Selection) => void;
  } = $props();
  // Each selection mounts a fresh form. Its pending replies belong only to that selection.
  const { choice, addresses, catalog, owner, initial, profiles, portfolio, connected, changeCurrency, remember, transfer, openCard } = untrack(() => props);
  const api = window.ipiDesktop.assets;
  const { network, currency: selected } = choice;
  const evm = "chainId" in network;
  const tokens = evm ? tokensFor(catalog, network) : [];
  const preset = tokens.find(t => t.contract === selected);
  const custom = evm && selected === "custom";
  const coin = nativeFor(network);
  const card = coin && selected !== "watch" ? coin : undefined;
  const profile = evm ? profiles.ethereum : network === bitcoin ? profiles.bitcoin : card ? profiles[card.profile] : undefined;
  const assetId = key(network) + (selected === "native" ? "" : ":" + selected.toLowerCase());
  const payable = catalog.transfers.includes(assetId);
  const ready = profile && catalog.reviews[profile.chain];
  const asset = evm ? currency(network, preset) : card;
  const included = catalog.base.includes(assetId);
  let deriving = $state(!!(card && owner && profile?.initialized && !Object.hasOwn(addresses, card.id)));
  let address = $state(owner && profile?.installed && profile.initialized && profile.address && profile.publicKey
    ? card ? addresses[card.id] : profile.address : null);
  const needsCard = $derived(!owner || (!!profile && !address));
  const unavailable = $derived(card && owner && profile?.initialized && !address);
  let live = true;
  let access = $state<boolean | null>();
  let copied = $state("Copy address");
  let copying = $state(false);
  let canvas = $state<HTMLCanvasElement>();
  let showing = $state(false);
  let drawing = $state(false);
  let failedQr = $state(false);
  let form = $state<HTMLFormElement>();
  let input = $state(choice.input);
  let version = 0;
  let busy = $state(false);
  let error = $state("");
  let result = $state.raw<Snapshot>();
  let spl = $state.raw<SolanaToken[]>();
  let verified = $state.raw<PortfolioEntry>();
  const target = $derived(initial?.entry ?? (custom ? verified : { networkKey: key(network), contract: preset?.contract }));
  const added = $derived(!!target && portfolio.has(target));

  onMount(() => {
    void checkAccess();
    return () => { live = false; };
  });
  async function checkAccess() {
    if (deriving && card && owner) {
      const value = await api.nativeAddresses(owner, [card.id]).then(result => result[card.id], () => undefined);
      if (!live) return;
      addresses[card.id] = value;
      if (profile?.installed && profile.initialized && profile.address && profile.publicKey) address = value;
      deriving = false;
    }
    if (!payable || !ready || !address) return;
    try { access = await window.ipiDesktop.payments.mainnetEnabled(...selector(asset)) === true; }
    catch { access = null; }
  }
  async function copy() {
    if (!address || !owner || copying) return;
    copying = true;
    try {
      if (card) await api.copyNative(owner, card.id, address);
      else await window.ipiDesktop.copyAddress(address);
      copied = "Address copied";
    } catch { copied = "Copy unavailable"; }
    finally { copying = false; }
  }
  async function qr() {
    if (!address || drawing || !canvas) return;
    drawing = true;
    try {
      if (!showing) await QRCode.toCanvas(canvas, address, { width: 202, margin: 4 });
      showing = !showing;
      failedQr = false;
    } catch { failedQr = true; }
    finally { drawing = false; }
  }
  function toggle() {
    if (!form?.isConnected || !owner || !target || (!added && needsCard)) return;
    if (custom && !added && input.trim().toLowerCase() !== target.contract?.toLowerCase()) return;
    portfolio.change(target, !added);
  }
  function reset() {
    version++;
    result = spl = verified = undefined;
    busy = false;
    error = "";
  }
  async function read(tokensOnly: boolean) {
    if (busy || needsCard || !owner || !form?.isConnected || !form.reportValidity()) return;
    reset();
    const request = version;
    const raw = custom || !profile ? input.trim() : address ?? "";
    const active = () => live && form?.isConnected && request === version;
    busy = true;
    if (evm || card) portfolio.clearChecks({ networkKey: key(network), contract: custom ? raw : preset?.contract });
    try {
      if (tokensOnly) {
        if (evm || network.id !== "solana") return;
        const rows = await api.solanaTokens(owner, raw);
        if (active()) spl = rows;
        return;
      }
      const { amount, reference, target } = await readAsset(owner, choice, raw, address);
      if (!active()) return;
      const time = new Date().toLocaleTimeString();
      if (target) {
        portfolio.checked(target, amount, time);
        if (custom) verified = target;
      }
      result = { network, currency: selected, input: custom || !profile ? reference : "", amount, time };
      remember(result);
    } catch (cause) {
      if (active()) error = "Balance unavailable. " + paymentError(cause);
    } finally { if (active()) busy = false; }
  }
</script>

{#if deriving}
  <p>Reading card address…</p>
{:else}
  <div class="network-heading">
    <h2>{initial?.entry.contract ? initial.symbol + " · " + network.name : network.name}</h2>
    <span class="tag">MAINNET · {evm ? "CHAIN ID " + network.chainId : profile ? "CARD ACCOUNT" : "WATCH ONLY"}</span>
  </div>
  <form autocomplete="off" bind:this={form} onsubmit={event => { event.preventDefault(); void read(false); }}>
    {#if !initial && evm}
      <ChoiceField id="asset-currency" label={"Asset on " + network.name} value={selected} onchange={changeCurrency}
        options={[
          { value: "native", label: network.symbol + " · Native coin" },
          ...tokens.map(token => ({ value: token.contract,
            label: token.symbol + " · " + token.contract.slice(0, 8) + "…" + token.contract.slice(-6) })),
          { value: "custom", label: "Other ERC-20 contract…" },
        ]} />
    {:else if !initial && coin}
      <ChoiceField id="native-mode" label="Account" value={selected} onchange={changeCurrency}
        options={[{ value: "native", label: "My card · " + coin.symbol }, { value: "watch", label: "Watch an external address" }]} />
    {/if}
    {#if preset}<div class="network-address"><span>Token contract</span><code>{preset.contract}</code></div>{/if}
    {#if custom}
      <label for="asset-contract">ERC-20 contract address
        <Input id="asset-contract" spellcheck="false" placeholder="0x…" maxlength={42} readonly={!!initial} required bind:value={input} oninput={reset} />
      </label>
      <p>Verify the contract with the issuer. Anyone can copy a token symbol.</p>
    {/if}
    {#if profile}
      <div data-membership>
        {#if included}
          Included in Card accounts
        {:else if !target}
          Check the balance to validate this contract before adding it.
        {:else if added && !initial}
          Already in Card accounts
        {:else if added}
          <Button class="text-button" variant="ghost" id="portfolio-remove" onclick={toggle}>Hide from Overview</Button>
          <small>Your keys and funds stay unchanged.</small>
        {:else}
          <Button class="button primary" id="portfolio-add" disabled={needsCard} onclick={toggle}>+ Add to Overview</Button>
          <small>{owner ? "Saved for this card on this computer." : "Connect an initialized card to save this account."}</small>
        {/if}
      </div>
      <div class="network-address card-address">
        <span>{card ? card.symbol + " address" : "Your address"} · {profile.chain === "ethereum" ? "Ethereum" : "Bitcoin"} card profile</span>
        <code id="native-address">{address ?? (unavailable ? "Card address unavailable." : "Open the matching card profile first.")}</code>
        {#if address}
          <div class="native-tools">
            <Button class="text-button" variant="ghost" id="native-copy" disabled={copying} onclick={copy}>{copied}</Button>
            <Button class="text-button" variant="ghost" id="native-show" disabled={drawing} aria-expanded={showing} onclick={qr}>
              {failedQr ? "QR unavailable" : showing ? "Hide QR" : "Show QR"}
            </Button>
          </div>
          <div class="native-qr" hidden={!showing}>
            <canvas bind:this={canvas} aria-label="{network.name} mainnet card address"></canvas>
            <p>{network.name} Mainnet · Address only. Confirm the network independently before use.</p>
          </div>
        {/if}
      </div>
      {#if card}<p>{card.instructions}</p>
      {:else if network === bitcoin}<p>Use Bitcoin Mainnet. Transfers require one confirmed input and a native SegWit recipient.</p>{/if}
      {#if payable}
        <p class="asset-caution" role="status" data-enabled>
          {#if address && !ready}This profile cannot sign. Check its recovery support and status on IPI Card. Avoid deposits.
          {:else if access === undefined}Check transfer availability before receiving funds.
          {:else if access === null}Transfer status unavailable. Avoid deposits.
          {:else if !connected}Card disconnected. Connect the matching card to prepare a transfer.
          {:else if !access}Preview only. Sending this asset is disabled on this installation.
          {:else}Real funds. Verify the network and asset before transferring.{/if}
        </p>
      {:else}
        <p class="asset-caution">Balance only. Wallet cannot send this asset. Avoid deposits.</p>
      {/if}
    {:else}
      <p>Check an existing {network.symbol} account. Wallet cannot sign for an external address.</p>
      <label for="watch-address">Public address
        <Input id="watch-address" spellcheck="false" placeholder={"exampleHint" in network ? network.exampleHint : ""} maxlength={128} required bind:value={input} oninput={reset} />
      </label>
      <p class="asset-caution">Only paste a public address. Never enter private keys or recovery words.</p>
    {/if}
    <div id="asset-balance" role="status">
      {#if busy}Checking…
      {:else if error}{error}
      {:else if spl}
        {#if spl.length}
          <small>Token balances · verify each mint independently</small><code>{input.trim()}</code>
          {#each spl as row}
            <div class="spl-balance"><strong>{formatUnits(row.balance, row.decimals, row.program)}</strong><code>{row.mint}</code></div>
          {/each}
        {:else}No nonzero SPL token balances found.{/if}
      {:else if result}
        <small>Balance at {result.time}</small><strong>{result.amount}</strong>
        {#if result.input}<code>{result.input}</code>{/if}
      {/if}
    </div>
    {#if needsCard}
      <p>{unavailable ? "Check the connected card and reopen this account." : profile
        ? "Open an initialized IPI Card or set up all three profiles." : "Connect an initialized IPI Card to check external balances."}</p>
    {/if}
    <div class="asset-actions">
      <Button type="submit" id="asset-check" class="button primary" disabled={busy || needsCard}>Check balance</Button>
      {#if needsCard}<Button variant="secondary" class="button secondary" id="asset-card" onclick={openCard}>Open IPI Card →</Button>{/if}
      {#if !evm && network.id === "solana"}
        <Button variant="secondary" class="button secondary" id="solana-tokens" disabled={busy || needsCard} onclick={() => read(true)}>Check SPL tokens</Button>
      {/if}
      {#if profile && payable && ready && address}
        <Button variant="secondary" class="button secondary" id="asset-transfer" disabled={access == null}
          onclick={() => { if (address && access != null) transfer(profile, address, asset); }}>
          {access === undefined ? "Checking access…" : access === null ? "Transfer unavailable" : !connected
            ? "Session activity →" : access ? "Prepare transfer →" : "Preview transfer →"}
        </Button>
      {/if}
    </div>
    <p class="asset-privacy">{profile ? "Reusing a card key links activity across networks. " : ""}Checking shares this public address with the selected network provider.</p>
  </form>
{/if}
