<script lang="ts">
  import { Button, ChoiceField, Input } from "rom-ui/controls";
  import { tick, untrack } from "svelte";
  import type { Asset, Contact } from "../electron/wallet-types";
  import { type Book, limit, networks, type OpenSend, paymentError } from "./recipients";

  const { book, openSend }: { book: Book; openSend: OpenSend } = $props();
  let rows = $state.raw(untrack(() => book.rows));
  let search = $state("");
  let removing = $state<string>();
  let editing = $state<string>();
  let name = $state("");
  let asset = $state<Asset>("ipi");
  let address = $state("");
  let feedback = $state("");
  let busy = $state(false);
  let form: HTMLFormElement;
  const full = $derived(!editing && rows.length >= limit);
  const query = $derived(search.toLowerCase().trim());
  const matches = $derived(rows.filter(row =>
    [row.name, row.address, networks[row.asset]].some(text => text.toLowerCase().includes(query))));

  function edit(row?: Contact) {
    removing = undefined;
    editing = row?.id;
    name = row?.name ?? "";
    address = row?.address ?? "";
    asset = row?.asset ?? "ipi";
    feedback = "";
    if (row) form.querySelector<HTMLInputElement>("[name=name]")?.focus();
  }

  async function change(operation: () => Promise<Contact[]>, message: string) {
    if (busy || !form?.isConnected) return;
    busy = true;
    // The card can lock during a write. Publish aria-busy before calling the bridge.
    await tick();
    if (!form?.isConnected) return;
    try {
      const updated = await operation();
      if (!form?.isConnected) return;
      rows = updated;
      edit();
      search = "";
      feedback = message;
    } catch (error) {
      if (form?.isConnected) feedback = paymentError(error);
    } finally { busy = false; }
  }

  function save(event: SubmitEvent) {
    event.preventDefault();
    if (!full) void change(() => book.save({ id: editing, name, asset, address }), "Recipient saved.");
  }
</script>

<div class="book-bar">
  <div>
    <strong>{book.lock ? "Encrypted on card" : "Local contacts"}</strong>
    <span id="book-count" role="status">{rows.length} / {limit}</span>
  </div>
  {#if book.lock}
    <Button class="button secondary" variant="secondary" id="book-lock" onclick={book.lock}>Lock contacts</Button>
  {/if}
</div>
<p class="book-storage">{book.lock
  ? "Contacts lock when you leave this page or 3 minutes after opening or saving. Select Send to use an address."
  : "These names and addresses are saved unencrypted on this computer for this IPI account."}</p>
<div class="send-layout recipients-layout">
  <section class="book">
    <h2>Saved recipients</h2>
    <label class="sr-only" for="find-contact">Search contacts</label>
    <Input type="search" id="find-contact" placeholder="Search by name or address" autocomplete="off" spellcheck="false"
      bind:value={search} oninput={() => { removing = undefined; }} />
    <div id="book-list">
      {#each matches as row (row.id)}
        <article class="contact-row">
          <div><strong>{row.name}</strong><small>{networks[row.asset]}</small></div>
          <code>{row.address}</code>
          <div class="inline-actions" data-id={row.id}>
            {#if removing === row.id}
              <Button variant="destructive" class="button secondary danger" data-action="remove" disabled={busy}
                onclick={() => change(() => book.remove(row.id), "Recipient removed.")}>Confirm removal</Button>
              <Button variant="ghost" class="text-button" data-action="keep" disabled={busy} onclick={() => { removing = undefined; }}>Cancel</Button>
            {:else}
              <Button variant="secondary" class="button secondary" data-action="send" disabled={busy} onclick={() => openSend(row.asset, row.address)}>Send</Button>
              <Button variant="ghost" class="text-button" data-action="edit" disabled={busy} onclick={() => edit(row)}>Edit</Button>
              <Button variant="ghost" class="text-button" data-action="ask" disabled={busy} onclick={() => { removing = row.id; }}>Remove</Button>
            {/if}
          </div>
        </article>
      {:else}
        {rows.length ? "No matching contacts." : "No recipients saved here yet."}
      {/each}
    </div>
  </section>
  <form class="form-panel" id="edit-contact" autocomplete="off" bind:this={form} onsubmit={save}
    onreset={() => edit()} aria-busy={busy || undefined}>
    <h3>{editing ? "Edit recipient" : "Add a recipient"}</h3>
    <label for="contact-name">Name<Input id="contact-name" name="name" maxlength={64} required autocomplete="off" spellcheck="false" bind:value={name} /></label>
    <ChoiceField id="contact-asset" label="Network" value={asset}
      options={Object.entries(networks).map(([value, label]) => ({ value, label }))}
      onchange={value => { if (Object.hasOwn(networks, value)) asset = value as Asset; }} />
    <label for="contact-address">Address<Input id="contact-address" name="address" autocomplete="off" spellcheck="false" required bind:value={address} /></label>
    <div class="inline-actions">
      <Button type="submit" class="button primary" disabled={busy || full}>Save recipient</Button>
      <Button type="reset" variant="secondary" class="button secondary" hidden={!editing} disabled={busy}>Cancel</Button>
    </div>
    <p role="status">{full ? "All 200 slots are in use. Edit or remove an existing recipient." : feedback}</p>
  </form>
</div>
