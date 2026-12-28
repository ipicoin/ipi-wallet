<script lang="ts">
  import { Button, Input } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { SharedAction, SharedBridge, SharedInventory, SharedReceipt, SharedReview, SharedStatus } from "../electron/shared-types";
  import type { OpenSend } from "./recipients";
  import PaymentRequest from "./PaymentRequest.svelte";
  import { readQrImage } from "./payment-qr";
  import { parseSharedLink, sharedLink } from "./shared-link";
  import { cardTraces, icon } from "./icons";
  import { formatIpi } from "./format";
  import SharedActivity from "./SharedActivity.svelte";
  import SharedItems from "./SharedItems.svelte";

  const { mode, status: snapshot, view, connected, unlocked, receipt, api, initial, requestReview, review }: {
    mode: "empty" | "loading" | "access" | "wallet" | "review" | "locked" | "refresh";
    view: string; connected: boolean; unlocked?: boolean;
    api: SharedBridge; initial?: SharedInventory; requestReview: (action: SharedAction) => void;
    status?: SharedStatus; receipt?: SharedReceipt; review?: SharedReview;
  } = $props();

  let send = $state<HTMLFormElement>();
  let qr = $state<HTMLDetailsElement>();
  const openSend: OpenSend = (asset, address, amount) => {
    if (asset !== "ipi" || !send?.isConnected || !qr) return;
    const recipient = send.querySelector<HTMLInputElement>("[name=recipient]")!;
    const value = send.querySelector<HTMLInputElement>("[name=amount]")!;
    recipient.value = address;
    value.value = amount ?? "";
    qr.open = false;
    qr.querySelector("form")?.reset();
    (amount ? recipient : value).focus();
  };

  let address = $state(""), imageName = $state(""), scanning = $state(false);
  let alert: HTMLDivElement;
  async function scan(image: HTMLInputElement) {
    const file = image.files?.[0];
    if (!file || scanning) return;
    imageName = address = "";
    scanning = true;
    alert.textContent = "";
    try {
      address = parseSharedLink(await readQrImage(file));
    } catch (reason) {
      if (alert?.isConnected) alert.textContent = reason instanceof Error ? reason.message : "Could not read QR image.";
    } finally { scanning = false; }
  }

  let switching = $state(false);
  let latest = $state.raw<SharedStatus>();
  let activity = $state.raw<ReturnType<typeof SharedActivity>>();
  const status = $derived(latest ?? snapshot);
  const blocked = $derived(!connected || Boolean(status?.pendingHash));

  export function refresh(state: SharedStatus, idle: () => boolean) {
    latest = state;
    return activity?.refresh(idle);
  }

  const labels: Record<SharedAction["kind"],string> = {
    create: "Create wallet", accept: "Accept invitation", invite: "Invite card", cancelInvite: "Cancel invitation", remove: "Remove card",
    deposit: "Add funds", send: "Send IPI", buy: "Buy NFT", list: "List NFT", cancel: "Cancel sale", transfer: "Send NFT",
    migrate: "Move NFTs into wallet", physical: "Transfer physical NFT",
  };
</script>

{#snippet addressLine(title: string, value: string)}
  <div class="shared-address"><span>{title}</span><code>{value}</code>
    <Button class="text-button" variant="ghost" data-copy={value}>{@html icon("copy")} <span>Copy</span></Button>
  </div>
{/snippet}
{#snippet discovery(current: SharedStatus)}
  <div data-discovery role="status">
    {#await api.discover(current.card)}
      Looking for wallets linked to this card…
    {:then results}
      {@const wallets = results.filter(entry => entry.vault !== current.vault)}
      {#if wallets.length}
        <h2>Wallets for this card</h2>
        <ul class="shared-rows">
          {#each wallets as wallet}
            <li><div>
              <strong>{wallet.role === "member" ? "Active membership" : "Invitation"}</strong> · {wallet.members} active {wallet.members === 1 ? "card" : "cards"}
              <br><code>{wallet.vault}</code></div>
              <Button class="button" data-open-wallet={wallet.vault}>{wallet.role === "member" ? "Open wallet" : "Check invitation"}</Button>
            </li>
          {/each}
        </ul>
        <p>Only recent activity is shown. Verify the address before opening a wallet.</p>
      {:else}
        No other wallets found in recent activity. You can also enter an address or use a QR image.
      {/if}
    {:catch}
      Recent wallets unavailable. Use a wallet address or QR image to check access.
    {/await}
  </div>
{/snippet}
{#snippet attach()}
  <form data-action="attach" inert={scanning}>
    <label for="open-vault">Wallet address or link<Input id="open-vault" name="address" bind:value={address} placeholder="ipi1… or ipi-vault:…" required spellcheck="false" autocomplete="off" /></label>
    <div class="shared-actions"><Button type="submit" class="button">Check access</Button>
      <Button class="text-button" variant="ghost" data-load-qr>Read QR image</Button>
      <Input type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="Wallet QR image"
        bind:value={imageName} onchange={event => scan(event.currentTarget)} />
    </div>
  </form>
{/snippet}
{#snippet amount(id: string, label: string, initial = "")}
  <label for={id}>{label} (IPI)<Input {id} name="amount" value={initial} inputmode="decimal" placeholder="0.00" autocomplete="off" required /></label>
{/snippet}

<div role="alert" bind:this={alert}></div>
<div class="shared-body">
  {#if mode === "empty"}
    <div class="empty-state"><h2>{connected ? "Set up your IPI Card" : "Connect an IPI Card"}</h2>
      <p>Insert an initialized card to open a shared wallet.</p>
      <Button class="button primary" data-open-card>Open IPI Card</Button>
    </div>
  {:else if mode === "loading"}
    <p role="status">Checking wallet access…</p>
  {:else if mode === "access"}
    {#if receipt}<p>Confirmed transaction <code>{receipt.txHash}</code> for wallet <code>{receipt.vault}</code></p>{/if}
    <section class="form-panel"><h2>Check wallet access</h2><Button class="button" data-command="refresh">Refresh</Button>{@render attach()}</section>
  {:else if mode === "review" && review}
    <form class="form-panel" data-action="confirm">
      <h2>Review · {labels[review.action]}</h2>
      <div class="review">
        <span>Network</span><strong>{IPI_NETWORK_NAME} · {review.chainId}</strong>
        <span>Signing card</span><strong>{review.card}</strong>
        <span>Wallet</span><strong>{review.vault ?? "New wallet"}</strong>
        {#each review.details as {label, value}}<span>{label}</span><strong>{value}</strong>{/each}
        <span>Network fee</span><strong>{formatIpi(review.fee)} from this card</strong>
        <span>Review expires</span><strong>{new Date(review.expiresAt).toLocaleString()}</strong>
      </div>
      {#each review.warnings as warning}<p class="shared-warning">{warning}</p>{/each}
      {#if !unlocked}<label for="confirm-password">Card Password<Input id="confirm-password" type="password" minlength={10} maxlength={128} required autocomplete="current-password" /></label>{/if}
      <div class="shared-actions">
        <Button class="button" variant="secondary" data-command="back">Cancel</Button>
        <Button type="submit" class="button primary">{unlocked ? "Sign and submit" : "Unlock, sign and submit"}</Button>
      </div>
    </form>
  {:else if mode === "wallet" && status}
    {@const vault = status.vault}
    {@const member = vault && status.role === "member"}
    {#if receipt}<div role="status" class="shared-confirmed">Confirmed in block {receipt.height} <code>{receipt.txHash}</code></div>{/if}
    {#if status.pendingHash}
      <div class="shared-warning">
        <p role="status">{status.canAcknowledge ? "No indexed receipt after expiry." : "Waiting for the receipt."}
          Transaction <code>{status.pendingHash}</code></p>
        <Button data-command="refresh" class="button">Check status</Button>
        {#if status.canAcknowledge}
          <details>
            <summary>Review an expired transaction</summary>
            <p>Only continue after checking the original transaction and balances. This does not cancel it.</p>
            <form data-action="acknowledge">
              <label><Input type="checkbox" required /> I checked the transaction and balances.</label>
              <Button type="submit" class="button" size="content">Acknowledge and clear pending status</Button>
            </form>
          </details>
        {/if}
      </div>
    {/if}
    {#if status.notice}<div class="shared-warning">{status.notice}</div>{/if}
    {#if !connected}<p class="shared-warning">View only. Insert the same card to sign.</p>{/if}
    {#if !vault || !member}
      {@const invited = status.role === "invited" && vault}
      {@const { create: fee, standard, deposit, reserve, funded } = status.budget}
      {#if !invited && !status.pendingHash}{@render discovery(status)}{/if}
      <div class="shared-setup"><section class="form-panel">
        {#if invited}
          <h2>Join this wallet</h2><p>Wallet <code>{vault}</code></p>
          <p>Check this address with the person who invited you. Anyone can send an invitation.</p>
          <p>All active cards have equal control over the funds, NFTs and membership. Your existing card assets stay on your address until you move them.</p>
          <p>Keep at least <strong>{formatIpi(standard)}</strong> on this card for the acceptance fee. A current member can send it from the shared balance to your card address below.</p>
          <Button class="button primary" data-command="accept" disabled={blocked}>Review invitation</Button>
        {:else}
          <h2>Set up your wallet</h2>
          <p>Create one address for your IPI and NFT purchases. Cards you add later share the same holdings.</p>
          <p>Creation fee <strong>{formatIpi(fee)}</strong> · Available on this card <strong>{formatIpi(status.cardBalance)}</strong></p>
          <form data-action="create">{@render amount("initial-amount", "Initial deposit from this card", "0")}
            {#if deposit !== "0"}
              <Button class="text-button" variant="ghost" size="content" data-fund={formatIpi(deposit).split(" ")[0]}>Use balance and keep {formatIpi(reserve)} for 10 standard actions</Button>
            {/if}
            {#if !funded}<p class="shared-warning">Fund the card address below to cover the creation fee.</p>{/if}
            <Button type="submit" class="button primary" disabled={blocked || !funded}>Review wallet creation</Button>
          </form>
        {/if}
      </section>
      <section class="form-panel"><h2>Already have a wallet?</h2>
        <p>Open it on this device or check an invitation. Find the wallet QR under Cards on a linked device.</p>{@render attach()}
        <p>Check the address before continuing. Opening a wallet does not grant access or move funds.</p>
      </section></div>
    {:else if view === "cards"}
      <section class="form-panel">
        {@render addressLine("Wallet", vault)}
        <details data-wallet-link><summary>Open on another device</summary>
          <p>Use this link in Wallet with an active or invited card. It contains only the public address, network and Vault version.</p>
          <div class="qr-frame" role="img" aria-label="Open wallet QR code"><canvas></canvas></div>
          <code>{sharedLink(vault)}</code>
        </details>
        {#each [false, true] as invitation}
          {#if !invitation || status.invitations.length}
            <h2>{invitation ? "Pending invitations" : "Active cards"}</h2>
            <ul class="shared-rows">
              {#each invitation ? status.invitations : status.members as address}
                <li><div><code>{address}</code> {#if address === status.card}<span class="tag green">This card</span>{/if}</div>
                  <Button class="text-button danger" variant="destructive" data-command={invitation ? "cancelInvite" : "remove"} data-address={address}
                    disabled={blocked || (!invitation && status.members.length === 1)}>{invitation ? "Cancel invitation" : "Remove"}</Button>
                </li>
              {/each}
            </ul>
            {#if !invitation && status.members.length === 1}<p>At least one card must remain active.</p>{/if}
          {/if}
        {/each}
        <hr><h3>Invite another card</h3>
        <p>Use the address shown under “This card” on the other device. The new card needs at least {formatIpi(status.budget.standard)} to accept. You can send it from the shared wallet to the new card.</p>
        <form data-action="invite"><label for="invite-address">New card address<Input id="invite-address" name="address" placeholder="ipi1…" autocomplete="off" spellcheck="false" required /></label>
          <Button type="submit" class="button primary" disabled={blocked}>Review invitation</Button>
        </form>
        {#if !status.pendingHash}<details data-switch bind:open={switching}><summary>Open a different wallet</summary>{#if switching}{@render discovery(status)}{/if}{@render attach()}</details>{/if}
      </section>
    {:else if view === "send-card"}
      <section class="form-panel">
        {@render addressLine("From wallet", vault)}
        <p>Available <strong>{formatIpi(status.balance)}</strong> · Card balance for fees <strong>{formatIpi(status.cardBalance)}</strong></p>
        <form data-action="send" bind:this={send}>
          <label for="shared-recipient">Recipient address<Input id="shared-recipient" name="recipient" placeholder="ipi1…" required autocomplete="off" spellcheck="false" /></label>
          {@render amount("shared-amount", "Amount")}<Button type="submit" class="button primary" disabled={blocked}>Review payment</Button>
        </form>
      </section>
      <details data-pay-qr bind:this={qr}><summary>Pay by QR</summary><PaymentRequest {openSend} /></details>
    {:else if view === "receive-card"}
      <section class="receive-card"><strong>{IPI_NETWORK_NAME}</strong>
        <div class="qr-frame" role="img" aria-label="Shared wallet payment QR code"><canvas></canvas></div>
        {@render addressLine("Wallet", vault)}
        <p>Use this address for IPI and the supported NFT collections on {IPI_NETWORK_NAME} only.</p>
        <p>IPI Digital <code>{status.digital}</code></p>
        {#if status.physical}<p>Physical NFT <code>{status.physical}</code></p>{/if}
      </section>
    {:else if view === "nfts"}
      <SharedItems {api} {status} {initial} review={requestReview} disabled={blocked} />
    {:else}
      {@const count = status.members.length}
      {@const balance = formatIpi(status.balance)}
      <section class="portfolio-card personal">
        {@html cardTraces("ipi")}
        <div class="portfolio-top">
          <small>Shared balance</small>
          <div class="portfolio-value" class:precise={balance.length > 14}>{balance}</div>
          <Button class="text-button shared-members" variant="ghost" data-go="cards">{@html icon("cards")} <span>{count} active card{count === 1 ? "" : "s"}</span> {@html icon("arrow")}</Button>
          <div class="portfolio-actions">
            <Button class="button primary" data-go="receive-card">{@html icon("receive-card")} Receive</Button>
            <Button class="button" variant="secondary" data-go="send-card">{@html icon("send-card")} Send</Button>
            <Button class="button" variant="secondary" data-go="nfts">{@html icon("nfts")} My NFTs</Button>
          </div>
        </div>
        <div class="portfolio-account">{@render addressLine("Wallet", vault)}</div>
      </section>
      <SharedActivity {api} {status} bind:this={activity} />
    {/if}
    {#if !member || view === "cards" || view === "overview"}
      <section class="form-panel">
        <h2>This card</h2>
        {@render addressLine("Card address", status.card)}
        <p>Card balance <strong data-card-balance>{formatIpi(status.cardBalance)}</strong>. Keep enough here for network fees.</p>
        {#if member}
          <details><summary>Add funds from this card</summary>
            <form data-action="deposit">{@render amount("deposit-amount", "Amount to add")}<Button type="submit" class="button" disabled={blocked}>Review deposit</Button></form>
          </details>
        {/if}
      </section>
    {/if}
  {:else}
    <p>{mode === "locked" ? "Card locked. " : ""}<Button class="button" data-command="refresh">Refresh wallet</Button></p>
  {/if}
</div>
