<script lang="ts">
  import { tick } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import { IPI_NETWORK_NAME, IPI_CHAIN_ID } from "../electron/ipi-network";
  import { formatIpi } from "./format";
  import { assetIcon, cardTraces, icon } from "./icons";
  import SavedRecipients from "./SavedRecipients.svelte";
  import TransferHistory from "./TransferHistory.svelte";
  import PaymentRequest from "./PaymentRequest.svelte";
  import Portfolio from "./Portfolio.svelte";
  import Nfts from "./Nfts.svelte";
  import Mainnet from "./Mainnet.svelte";
  import type { OpenSend } from "./recipients";
  import Contacts from "./Contacts.svelte";
  import type { ViewName, AssetDetails } from "./main";

  const {
    view, assets, active, account, caption, blockHeight, securityToast, openSend, chains, restart, refresh,
    unlock, lock, changePassword, recover, navigate, initialize, chooseAsset,
  }: {
    unlock: (event: SubmitEvent) => void; lock: () => void;
    changePassword: (event: SubmitEvent) => void; recover: (event: SubmitEvent) => void;
    navigate: (view: ViewName) => void; initialize: () => void; chooseAsset: (asset: AssetDetails["asset"]) => void;
    view: ViewName; assets: AssetDetails[]; active: AssetDetails; account: AccountStatus;
    openSend: OpenSend; chains: Record<"ethereum" | "bitcoin", ChainAccountStatus>; restart: () => void; refresh: () => void;
    caption: string; blockHeight: string; securityToast: string;
  } = $props();
  const ready = $derived(!!(active.initialized && active.address));
  const allInstalled = $derived(assets.every(profile => profile.installed));
  const canInitialize = $derived(account.cardConnected && allInstalled);
  const initialized = $derived(assets.filter(profile => profile.initialized));
  const recovering = $derived(initialized.some(profile => profile.security.state === "blocked"));
  const canRecover = $derived(initialized.every(p => p.security.recoverySupported && p.security.recoveryTriesRemaining !== 0));

  // A lock event replaces only the access controls. Keep the current change-password draft.
  let unlocked = $derived(account.unlocked);
  export function locked() { unlocked = false; }

  let history = $state.raw<ReturnType<typeof TransferHistory>>();
  export async function showTransfers(sender: string, refreshBalance: () => void, latest?: CardTransfer) {
    await tick();
    return history?.showTransfers(sender, refreshBalance, latest);
  }

  let review = $state.raw<SendReview & { total: string }>();
  export function setReview(next?: SendReview) {
    review = next && { ...next, total: String(BigInt(next.amount) + BigInt(next.fee)) };
  }
</script>

{#snippet notice(title: string, message: string)}
  <div class="notice"><span>i</span><div><strong>{title}</strong><p>{message}</p></div></div>
{/snippet}
{#snippet transfer()}
  <form class="form-panel" id="send-form" data-send-source="card">
    {#if account.address}<SavedRecipients owner={account.address} asset="ipi" />{/if}
    <label for="send-recipient">Recipient address<Input id="send-recipient" autocomplete="off" spellcheck="false" placeholder="ipi1…" required /></label>
    <label for="send-amount">Amount<div class="amount-input"><Input id="send-amount" inputmode="decimal" autocomplete="off" placeholder="0.00" required /><span>IPI</span></div></label>
    <div class="review" id="send-review" aria-live="polite">
      <span>Network</span><strong>{IPI_NETWORK_NAME} · {IPI_CHAIN_ID}</strong>
      {#if review}
        <span>From</span><strong>{review.sender}</strong>
        <span>Recipient</span><strong>{review.recipient}</strong>
        <span>Amount</span><strong>{formatIpi(review.amount)}</strong>
        <span>Network fee</span><strong>{formatIpi(review.fee)}</strong>
        <span>Total debit</span><strong>{formatIpi(review.total)}</strong>
        <span>Balance before</span><strong>{formatIpi(review.balance)}</strong>
      {:else}
        <span>Network fee</span><strong>0.0003 IPI</strong>
        <span>Source</span><strong>{account.address}</strong>
      {/if}
    </div>
    <label id="inline-unlock" for="send-password" hidden>Card Password<Input id="send-password" type="password" minlength={10} maxlength={128} autocomplete="off" disabled /></label>
    <div class="dialog-error" role="alert" id="send-error"></div>
    <Button type="submit" class="button primary wide" id="send-submit">Review card transfer</Button>
  </form>
{/snippet}

{#if view === "send-card" || view === "receive-card"}
  <div class="asset-switcher" role="group" aria-label="Card account">
    {#each assets as detail}
      <Button size="content" variant="ghost" class={detail.asset === active.asset ? "active" : ""} aria-pressed={detail.asset === active.asset} data-asset-switch={detail.asset}>
        {@html assetIcon(detail.asset)}<span>{detail.symbol}<small>{detail.network}</small></span>
      </Button>
    {/each}
  </div>
{/if}
{#if account.exists && !account.cardConnected && ["overview", "send-card", "hardware"].includes(view)}
  {@render notice("View-only wallet session", "Balances and receive addresses stay available. Insert or tap the same IPI Card and unlock it before signing any operation.")}
{/if}

{#if view === "overview"}
  <Portfolio {assets} {active} {account} {ready} {canInitialize} profiles={chains}
    {caption} {blockHeight} {initialize} {navigate} {chooseAsset} />
  {#if active.asset === "ipi" && account.exists}<TransferHistory bind:this={history} owner={account.address!} connected={account.cardConnected} />{/if}
{:else if view === "nfts"}
  <Nfts owner={account.address} />
{:else if view === "send-card"}
  {#if !account.exists}
    {@render notice("Connect your IPI Card first", "An initialized IPI Card is required to send funds.")}
  {:else if active.asset !== "ipi"}
    <Mainnet owner={account.address!} profile={chains[active.asset]} ready={active.initialized && account.cardConnected} {restart} {refresh} />
  {:else}
    <div class="send-layout">
      {#if account.unlocked && account.cardConnected}{@render transfer()}{/if}
      <TransferHistory bind:this={history} owner={account.address!} connected={account.cardConnected} />
      {#if !account.unlocked && account.cardConnected}
        <div class="form-panel send-locked"><h3>Card locked</h3>
          <p>Unlock your card to sign a transfer. You can check earlier transfers while it stays locked.</p>
          <Button class="button secondary" variant="secondary" data-go-security onclick={() => navigate("security")}>Unlock in Security</Button>
          <details><summary>Preview a transfer</summary>{@render transfer()}</details>
        </div>
      {/if}
    </div>
  {/if}
{:else if view === "receive-card"}
  {#if active.asset !== "ipi"}{@render notice("Real network — real funds", "Use only the selected network. Check the complete address before transferring funds.")}{/if}
  {#if ready}
    <div class="receive-card"><span class="tag">{active.symbol} · {active.network.toUpperCase()}</span>
      <div class="qr-frame" role="img" aria-label="QR code containing this {active.symbol} address"><canvas id="receive-qr"></canvas></div>
      <code id="receive-address"></code><p id="qr-caption">Scan to receive {active.symbol}{active.asset === "ipi" ? ` on ${IPI_NETWORK_NAME}` : ""}.</p>
      {#if active.asset === "ipi"}
        <form id="request-amount"><label for="request-ipi">Request an amount in IPI<Input id="request-ipi" name="amount" inputmode="decimal" autocomplete="off" placeholder="Optional" maxlength={40} /></label>
          <Button type="submit" class="button secondary" variant="secondary">Update QR</Button><div role="alert"></div>
        </form>
      {/if}
      <p>Its private key was generated and remains inside the dedicated {active.symbol} applet.</p>
      <Button class="button secondary" variant="secondary" id="copy-address">Copy address</Button>
    </div>
  {:else}
    {@render notice(`${active.symbol} address is not ready`, allInstalled ? "Initialize the complete card with one shared password for IPI, ETH and BTC." : "Insert a fully provisioned IPI Card.")}
    <div class="empty-state"><div class="qr-placeholder">▦</div><h3>No {active.symbol} address yet</h3><p>Initialization is one-way and private keys cannot be exported.</p>
      <Button class="button primary" id="receive-create" onclick={initialize} disabled={!allInstalled}>Initialize entire card</Button>
    </div>
  {/if}
{:else if view === "contacts"}
  {#if account.address}<Contacts {account} {openSend} />{:else}{@render notice("Connect an IPI Card", "Contacts are stored separately for each IPI address.")}{/if}
{:else if view === "checkout"}
  {#if account.cardConnected && account.address}<PaymentRequest {openSend} />{:else}{@render notice("Connect an IPI Card", "Insert an initialized IPI Card to read a transfer request.")}{/if}
{:else if view === "hardware"}
  {@const remaining = 3 - initialized.length}
  <div class="hardware-card">
    <div class="physical-card">{@html cardTraces("ipi")}<span class="contact-chip" aria-hidden="true"></span><strong>I PROVE IT</strong><small>CARD-ONLY WALLET</small></div>
    <div><span class="tag">{account.exists && !account.cardConnected ? "VIEW-ONLY SESSION" : "SEPARATE CARD PROFILES"}</span>
      <h2>One card.<br>Three isolated keys.</h2><p>The IPI profile has its own key. The Ethereum key controls EVM, Cosmos SDK, XRP, TRX, LTC and DASH accounts. The Bitcoin key also controls DOGE. Each key stays in a separate applet on the card.</p>
      <dl>
        <div><dt>Reader</dt><dd>{account.cardConnected ? account.reader : "Card removed"}</dd></div>
        {#each assets as profile}
          {@const network = profile.asset === "ipi" ? IPI_NETWORK_NAME : "Mainnet"}
          <div><dt>{profile.name} applet</dt><dd>{profile.asset === "ipi" && account.exists && !account.cardConnected ? "Session active · card removed" : profile.initialized ? `Initialized · ${network}` : profile.installed ? `Factory state · ${network}` : profile.asset === "ipi" && account.cardConnected ? "Not installed" : "Unavailable"}</dd></div>
        {/each}
        <div><dt>Keys ready</dt><dd>{initialized.length} / 3</dd></div>
        <div><dt>Signing</dt><dd>{account.cardConnected ? "Physical card available" : "Blocked until card returns"}</dd></div>
        <div><dt>Private keys</dt><dd>Card only · no backup</dd></div>
      </dl>
      {#if canInitialize && remaining > 0}
        <Button class="button primary wide" id="initialize-all" onclick={initialize}>Initialize card · create {remaining} remaining {remaining === 1 ? "key" : "keys"}</Button>
      {/if}
    </div>
  </div>
{:else if view === "security"}
  {#if !account.cardConnected}
    {@render notice(account.exists ? "Insert the session IPI Card" : "Insert an IPI Card", account.exists ? "This view-only session cannot unlock or sign until the same physical card is connected again." : "Security controls become available when a supported card is connected.")}
  {:else if !initialized.length}
    {@render notice("Card profiles are in factory state", "Initialize the card before using password controls.")}
    <Button class="button primary" id="initialize-all" onclick={initialize}>Initialize card</Button>
  {:else}
    {#if recovering}
      {@render notice("CARD BLOCKED", canRecover ? "Normal unlock is disabled. Enter the Recovery Password to set one new Card Password for every initialized profile; all addresses and private keys remain unchanged." : "Recovery is unavailable on at least one profile because it uses the older protocol or its 10 Recovery Password attempts were exhausted. Private keys cannot be exported.")}
    {:else if securityToast}
      <div class="security-toast" role="status"><span>{@html icon("check")}</span>{securityToast}</div>
    {/if}
    <div class="form-panel settings">
      {#if !recovering}<h3>Card access</h3>{/if}
      {#each initialized as profile}
        {@const security = profile.security}
        <div class="setting-row"><div><strong>{profile.symbol}</strong><span>Card Password: {security.triesRemaining} / {security.retryLimit} · Recovery: {security.recoveryTriesRemaining} / {security.recoveryRetryLimit}</span></div>
          <span class="tag" class:green={security.state !== "blocked"}>{security.state.toUpperCase()}</span>
        </div>
      {/each}
      {#if !recovering}
        <div id="security-access">
          {#if account.exists}
            {#if unlocked}
              <Button class="button secondary" variant="secondary" id="security-lock" onclick={lock}>Lock IPI now</Button>
            {:else}
              <form id="unlock-form" onsubmit={unlock}>
                <label for="unlock-password">Card Password<Input id="unlock-password" type="password" minlength={10} maxlength={128} autocomplete="current-password" required /></label>
                <Button type="submit" class="button secondary wide" variant="secondary">Unlock IPI for one signing attempt</Button>
              </form>
            {/if}
          {/if}
        </div>
      {/if}
      {#if !recovering || canRecover}
        {@const current = recovering ? "recovery-password" : "current-password"}
        {@const next = recovering ? "recovery-new-password" : "new-password"}
        <h3>{recovering ? "Recover card access" : "Change the Card Password"}</h3>
        {#if !recovering}<p>One password protects every initialized IPI, ETH and BTC profile.</p>{/if}
        <form id={recovering ? "recovery-form" : "change-password-form"} onsubmit={recovering ? recover : changePassword}>
          <label for={current}>{recovering ? "Recovery Password" : "Current Card Password"}<Input id={current} type="password" minlength={10} maxlength={128} autocomplete="current-password" required /></label>
          <label for={next}>New Card Password<Input id={next} type="password" minlength={10} maxlength={128} autocomplete="new-password" required /></label>
          <label for="{next}-repeat">Repeat new Card Password<Input id="{next}-repeat" type="password" minlength={10} maxlength={128} autocomplete="new-password" required /></label>
          <div class="dialog-error" id="security-error"></div>
          <Button type="submit" class="button primary wide">{recovering ? "Recover all card profiles" : "Change password on all profiles"}</Button>
        </form>
      {/if}
    </div>
  {/if}
{:else}
  <div class="form-panel settings">
    <h3>Networks</h3>
    {#each [[IPI_NETWORK_NAME, "Cosmos · " + IPI_CHAIN_ID], ["Ethereum Mainnet", "Chain ID 1 · Native ETH"], ["Bitcoin Mainnet", "Native SegWit · P2WPKH"]] as [name, detail]}
      <div class="setting-row"><div><strong>{name}</strong><span>{detail}</span></div><span class="tag">CONFIGURED</span></div>
    {/each}
    <h3>Security mode</h3><div class="setting-row"><div><strong>Fail closed</strong><span>Unavailable or unverified operations cannot be signed.</span></div><span class="tag green">ACTIVE</span></div>
    <h3>Developer</h3><div class="setting-row"><div><strong>Endpoint details</strong><span>Ethereum and Bitcoin endpoints can be configured at launch.</span></div></div>
  </div>
{/if}
