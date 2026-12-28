<script lang="ts">
  import { onMount } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import type { PaymentTarget } from "../electron/mainnet-types";
  import { parseTag, validMemo } from "../electron/native-coins";
  import { deriveCardCredential } from "./card-kdf";
  import MainnetSummary from "./MainnetSummary.svelte";
  import MainnetReceipt from "./MainnetReceipt.svelte";
  import SavedRecipients from "./SavedRecipients.svelte";
  import { paymentError } from "./recipients";
  import { type Selection, selector, matchesSelection, mainnetPanel, mainnetReview, mainnetReceipt } from "./payments";

  const { owner, profile, ready, asset, restart, refresh, back = false }: {
    owner: string; profile: ChainAccountStatus; ready: boolean; asset?: Selection;
    restart: () => void; refresh: () => void; back?: boolean;
  } = $props();

  const bridge = window.ipiDesktop.payments;
  const panel = $derived(mainnetPanel(profile.chain, asset));
  let form = $state<HTMLFormElement>();
  let enabled = $state<boolean>();
  let busy = $state(false);
  let error = $state("");
  type Receipt = ReturnType<typeof mainnetReceipt>;
  let history = $state.raw<Receipt[] | null>();
  let pending = $state.raw<ReturnType<typeof mainnetReview> & { instruction: [PaymentTarget?] }>();
  let receipt = $state.raw<Receipt>();

  onMount(() => {
    const target = selector(asset);
    const { chain } = profile;
    void bridge.mainnetHistory(chain, ...target).then(rows => {
      history = rows.filter(row => matchesSelection(row, profile, asset)).map(mainnetReceipt);
    }).catch(() => { history = null; });
    void bridge.mainnetEnabled(...target).then(result => { enabled = result === true; })
      .catch(() => { enabled = false; });
  });

  async function prepare(event: SubmitEvent) {
    event.preventDefault();
    if (busy || enabled === undefined || !form?.isConnected) return;
    const source = form;
    const recipient = source.querySelector<HTMLInputElement>("#send-recipient")!.value.trim();
    const amount = source.querySelector<HTMLInputElement>('[name="amount"]')!.value.trim();
    const controls = source.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,button");
    controls.forEach(item => { item.disabled = true; });
    busy = true;
    error = "";
    try {
      const tag = parseTag(source.querySelector<HTMLInputElement>("#send-tag")?.value ?? "");
      const memo = source.querySelector<HTMLInputElement>("#send-memo")?.value || undefined;
      if (memo !== undefined && !validMemo(memo)) {
        throw new Error("Use up to 128 printable ASCII characters without outer spaces in the public memo.");
      }
      const instruction = selector(asset, tag, memo);
      const review = await bridge.reviewMainnet(profile.chain, recipient, amount, ...instruction);
      if (!source.isConnected) return;
      const summary = mainnetReview(review, profile, recipient, amount, asset, tag, memo);
      pending = { ...summary, instruction };
    } catch (cause) {
      error = paymentError(cause);
      controls.forEach(item => { item.disabled = false; });
    } finally { busy = false; }
  }

  // Bind the only confirmation to this mounted review. Never carry the password across views.
  async function authorize(event: SubmitEvent) {
    event.preventDefault();
    const auth = event.currentTarget as HTMLFormElement;
    if (busy || error || !enabled || !pending || !auth.isConnected) return;
    const { review, instruction } = pending;
    const expiresAt = Date.parse(review.expiresAt);
    const password = auth.querySelector<HTMLInputElement>('[type="password"]')!;
    const value = password.value;
    password.value = "";
    busy = true;
    try {
      if (!profile.credentialSalt || Date.now() >= expiresAt) throw new Error("Review expired. Verify the request again.");
      const credential = await deriveCardCredential(value, profile.profile, profile.credentialSalt);
      if (!auth.isConnected || pending?.review !== review) return;
      if (Date.now() >= expiresAt) throw new Error("Review expired. Verify the request again.");
      const result = await bridge.executeMainnet(profile.chain, review.reviewId, credential, profile.credentialSalt, ...instruction);
      if (!auth.isConnected) return;
      if (result.reviewId !== review.reviewId || !matchesSelection(result, profile, asset) ||
          result.coin?.tag !== review.coin?.tag || result.coin?.memo !== review.coin?.memo || result.recipient !== review.recipient || result.amount !== review.amount) {
        throw new Error("Submission uncertain. Check the transaction independently before sending again.");
      }
      receipt = mainnetReceipt(result);
      pending = undefined;
      refresh();
    } catch (cause) {
      error = paymentError(cause);
    } finally { busy = false; }
  }
</script>

{#if back}<Button class="text-button" variant="ghost" id="assets-back" onclick={restart}>← Back to account</Button>{/if}
<div class="send-layout" id="mainnet">
  <section class="form-panel" data-plan>
    {#if receipt}
      <MainnetReceipt {receipt} />
      <Button class="button secondary" variant="secondary" onclick={restart}>Done</Button>
    {:else if pending}
      <MainnetSummary summary={pending} />
      <div data-authorization>
        {#if !enabled}
          <Button class="button secondary" variant="secondary" onclick={restart}>Close preview</Button>
        {:else}
          <form class="authorize-payment" onsubmit={authorize}>
            <p>Review expires at {new Date(pending.review.expiresAt).toLocaleTimeString()}.</p>
            {#if !error}
              <label class="risk-check"><Input type="checkbox" required /> I checked the network, asset, address and amount. This sends real funds on Mainnet.</label>
              <label for="authorize-password">Card Password<Input id="authorize-password" type="password" minlength={10} maxlength={128} autocomplete="off" disabled={busy} required /></label>
            {/if}
            <div class="inline-actions">
              {#if !error}<Button type="submit" class="button primary" disabled={busy}>{busy ? "Verifying…" : "Sign and send on Mainnet"}</Button>{/if}
              <Button class="button secondary" variant="secondary" disabled={busy} onclick={restart}>{error ? "Back to review" : "Cancel"}</Button>
            </div>
            <div class="dialog-error" role="alert">{error}</div>
          </form>
        {/if}
      </div>
    {:else}
      <h3>{panel.name}</h3>
      {#if panel.contract}<p>Token contract</p><code>{panel.contract}</code>{/if}
      <p>{panel.instructions}</p>
      {#if ready}
        <form id="mainnet-form" bind:this={form} onsubmit={prepare}>
          {#if !asset || ("chainId" in asset && asset.chainId === 1 && asset.contract === null)}
            <SavedRecipients {owner} asset={profile.chain} />
          {/if}
          <label for="send-recipient">Recipient address<Input id="send-recipient" autocomplete="off" spellcheck="false" maxlength={90} placeholder={panel.hint} required /></label>
          {#if panel.tag}
            <label for="send-tag">Destination tag (optional)<Input id="send-tag" name="tag" autocomplete="off" inputmode="numeric" placeholder="Leave empty only if no tag is required" /></label>
          {/if}
          {#if panel.memo}
            <label for="send-memo">Public memo (optional)<Input id="send-memo" name="memo" autocomplete="off" spellcheck="false" placeholder="Exact reference required by the recipient" /></label>
            <p>The provider sees the memo during simulation. Never enter a password or private information.</p>
          {/if}
          <label for="mainnet-amount">Amount in {panel.symbol}<Input id="mainnet-amount" name="amount" inputmode="decimal" maxlength={80} autocomplete="off" required /></label>
          <Button type="submit" class="button primary wide" disabled={enabled === undefined || busy}>{panel.submit}</Button>
          <div class="dialog-error" role="alert">{error}</div>
        </form>
      {:else}
        <p>Connect an initialized card to prepare a transfer.</p>
      {/if}
    {/if}
  </section>
  <section class="transfer-history">
    <h2>Session activity</h2>
    <p data-mode>{enabled === undefined ? "" : enabled
      ? "Real funds. Check the recipient independently. Wallet keeps these IDs only for this session."
      : "Preview only. You can check the fee. Signing is disabled for this asset."}</p>
    <div data-mainnet-history>
      {#if history === null}
        Session activity unavailable.
      {:else if history}
        {#each history as entry}
          <MainnetReceipt receipt={entry} />
        {:else}
          No transfers for this asset this session.
        {/each}
      {/if}
    </div>
  </section>
</div>
