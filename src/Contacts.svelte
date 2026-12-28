<script lang="ts">
  import { Button } from "rom-ui/controls";
  import { onMount, tick } from "svelte";
  import type { CardContactsInfo } from "../electron/wallet-types";
  import { deriveCardCredential, deriveContactsCredential, normalizeCardPassword } from "./card-kdf";
  import ContactsBook from "./ContactsBook.svelte";
  import { icon } from "./icons";
  import { type Book, cardBook, limit, type OpenSend, paymentError } from "./recipients";

  type Storage = "card" | "local";
  type Panel = { title: string; message: string } | { book: Book } | { salt: string; setup: boolean; tries: number };

  const { account, openSend }: { account: AccountStatus; openSend: OpenSend } = $props();
  const { cardContacts: card, payments } = window.ipiDesktop;
  const owner = $derived(account.address!);
  let storage = $state<Storage>(card ? "card" : "local");
  let panel = $state.raw<Panel>();
  let errorMessage = $state("");
  let busy = $state(false);
  let generation = 0;

  onMount(() => {
    void open(storage);
    return () => { generation++; };
  });

  function cardPanel(info: CardContactsInfo): Panel {
    if (info.state === "missing") return {
      title: "Contacts applet unavailable",
      message: "This card needs a compatible Contacts applet. Local contacts are stored separately and remain unencrypted.",
    };
    if (info.contactless) return {
      title: "Insert your card",
      message: "Use a trusted contact reader. Contactless access to the encrypted address book is disabled.",
    };
    if (info.state === "blocked" || (info.state === "active" && !info.tries)) return {
      title: "Contacts blocked", message: "No Contacts Password attempts remain. The wallet cannot recover this address book.",
    };
    const setup = info.state === "factory";
    if (setup && (!account.credentialSalt || account.security.state === "blocked" || !account.security.supported)) return {
      title: "Card verification required", message: "Open Security and check the IPI card profile before setting up contacts.",
    };
    return { setup, salt: info.salt, tries: info.tries };
  }

  async function open(next: Storage, lock = false, message = "") {
    // Switching tabs, locking or leaving invalidates every pending reader reply.
    const current = ++generation;
    storage = next;
    panel = undefined;
    busy = false;
    errorMessage = message;
    if (lock) {
      await tick();
      if (current !== generation) return;
      try { await card.lock(); }
      catch {
        if (current === generation) panel = {
          title: "Lock could not be confirmed", message: "Remove the card and close Wallet before continuing.",
        };
        return;
      }
    }
    if (current !== generation) return;
    if (next === "card" && !account.cardConnected) {
      panel = { title: "Card disconnected", message: "Insert the matching IPI Card into a trusted contact reader to open encrypted contacts." };
      return;
    }
    try {
      if (next === "card") {
        const info = await card.info(owner);
        if (current === generation) panel = cardPanel(info);
        if (current === generation && message) {
          await tick();
          if (current === generation) document.getElementById("book-password")?.focus();
        }
      } else {
        const rows = await payments.contacts(owner);
        if (current === generation) panel = { book: {
          rows, save: item => payments.saveContact(owner, item), remove: id => payments.removeContact(owner, id),
        } };
      }
    } catch (error) {
      if (current === generation) panel = next === "card"
        ? { title: "Card contacts unavailable", message: "Check the card and reader. Reopen Contacts to try again." }
        : { title: "Local contacts unavailable", message: paymentError(error) };
    }
  }

  function switchTab(event: KeyboardEvent) {
    if (!card || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "card" : event.key === "End" ? "local" : storage === "card" ? "local" : "card";
    const button = document.getElementById("book-" + next);
    button?.focus();
    button?.click();
  }

  async function unlock(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy || !form.isConnected || !panel || !("salt" in panel)) return;
    const current = generation;
    const { setup, salt } = panel;
    const password = form.querySelector<HTMLInputElement>("#book-password")!;
    const raw = password.value;
    const repeated = form.querySelector<HTMLInputElement>("#book-repeat")?.value;
    const verify = form.querySelector<HTMLInputElement>("#book-verify")?.value ?? "";
    form.reset();
    busy = true;
    errorMessage = "";
    let submitted = false;
    try {
      if (setup && raw !== repeated) throw new Error("Contacts Passwords do not match.");
      if (setup && normalizeCardPassword(raw) === normalizeCardPassword(verify)) {
        throw new Error("Choose a Contacts Password different from your Card Password.");
      }
      const credential = await deriveContactsCredential(raw, salt);
      if (current !== generation || !form.isConnected) return;
      const ipiSalt = account.credentialSalt;
      const ipi = setup ? await deriveCardCredential(verify, account.profile, ipiSalt) : null;
      if (current !== generation || !form.isConnected) return;
      submitted = true;
      const snapshot = ipi === null ? await card.unlock(owner, salt, credential)
        : await card.initialize(owner, salt, credential, ipi, ipiSalt);
      if (current === generation && form.isConnected) panel = { book: cardBook(owner, snapshot, () => void open("card", true)) };
    } catch (error) {
      if (current !== generation || !form.isConnected) return;
      if (submitted) return open("card", false, paymentError(error));
      busy = false;
      errorMessage = paymentError(error);
      password.focus();
    }
  }
</script>

<div id="contacts-view" data-storage={storage}>
  <div class="book-tabs" role="tablist" aria-label="Contact storage">
    {#if card}
      <Button size="content" variant="ghost" id="book-card" role="tab" aria-controls="contacts-panel"
        aria-selected={storage === "card"} tabindex={storage === "card" ? 0 : -1}
        onclick={() => storage !== "card" && open("card")} onkeydown={switchTab}>{@html icon("hardware")} On card</Button>
    {/if}
    <Button size="content" variant="ghost" id="book-local" role="tab" aria-controls="contacts-panel"
      aria-selected={storage === "local"} tabindex={storage === "local" ? 0 : -1}
      onclick={() => storage !== "local" && open("local", account.cardConnected && !!card)} onkeydown={switchTab}>
      {@html icon("contacts")} Local
    </Button>
  </div>
  <div id="contacts-panel" role="tabpanel" aria-labelledby={"book-" + storage}>
    {#if !panel}
      <p class="book-wait" role="status">Opening contacts…</p>
    {:else if "title" in panel}
      <div class="contact-notice" role="status">
        {@html icon("hardware")}<div><h2>{panel.title}</h2><p>{panel.message}</p></div>
      </div>
    {:else if "book" in panel}
      <ContactsBook book={panel.book} {openSend} />
    {:else}
      <div class="contact-gate">
        <section class="book-intro">
          <span class="book-seal">{@html icon("security")}</span>
          <h2>Encrypted contacts</h2>
          <p>Keep up to {limit} recipients on this IPI Card. The local address book stays separate.</p>
          <p>Insert your card into a trusted contact reader and leave it in place while using Contacts.</p>
          <p class="book-warning"><strong>No password recovery.</strong> Ten consecutive failed attempts permanently block contacts. The Card Password and Recovery Password cannot restore them.</p>
        </section>
        <form class="form-panel" id="card-contact-auth" autocomplete="off" onsubmit={unlock}>
          <h3>{panel.setup ? "Set up card contacts" : "Unlock card contacts"}</h3>
          <!-- Keep passwords out of reactive bindings. Wallet clears these DOM values on blur. -->
          {#if panel.setup}
            <p>Verify the existing Card Password once, then choose a separate Contacts Password with 10 to 128 characters.</p>
            <label>Card Password<input type="password" id="book-verify" autocomplete="off" required /></label>
          {:else}
            <p>{panel.tries} {panel.tries === 1 ? "attempt" : "attempts"} remaining</p>
          {/if}
          <label>Contacts Password<input type="password" id="book-password" autocomplete="off" required /></label>
          {#if panel.setup}
            <label>Repeat Contacts Password<input type="password" id="book-repeat" autocomplete="off" required /></label>
          {/if}
          <Button type="submit" class="button primary wide" disabled={busy}>{panel.setup ? "Set up contacts" : "Unlock contacts"}</Button>
          <div role="alert" class="dialog-error">{errorMessage}</div>
        </form>
      </div>
    {/if}
  </div>
</div>
