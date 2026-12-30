<script lang="ts">
  import { Button } from "rom-ui/controls";
  import { icon } from "../src/icons.js";
  import type { Account, Request, Review, Token } from "./api.js";

  const { active, token, review, image, existing, sending, transferred, busy, run, again, destination, onerror }: {
    active: Account; token: Token; review?: Review; image: Uint8Array;
    existing: boolean; sending: boolean; transferred: boolean; busy: boolean;
    run: (request: Request) => Promise<void>; again: () => void; destination: () => void; onerror: () => void;
  } = $props();
  const count = $derived(token.owners.length - 1);
  const missing = $derived(!count && existing);
  let preview = $state<string>();
  let sender: HTMLInputElement;
  let recipient: HTMLInputElement;

  function cancel() {
    sender.form?.reset();
    recipient.form?.reset();
    return run({ action: "cancel" });
  }

  $effect(() => {
    const url = URL.createObjectURL(new Blob([Uint8Array.from(image)], { type: "image/png" }));
    preview = url;
    return () => URL.revokeObjectURL(url);
  });
  $effect(() => { if (review) sender.focus(); });

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    form.reset();
    if (busy) return;
    if (review) void run({ action: "transfer", id: review.id, cardPassword: String(values.get("sender")), nftPassword: String(values.get("nft")) });
    else void run({ action: "recipient", password: String(values.get("recipient")) });
  }
</script>

<h1 id="title">{review ? "Potwierdź transfer" : sending ? "Wybierz odbiorcę" : transferred ? "NFT przekazane" : existing ? "Pakiet zweryfikowany" : "Pakiet NFT zapisany"}</h1>
<p class="lead" id="lead">
  {#if review}Transfer nr {token.owners.length} zmieni właściciela tylko w tym profilu. Masz 3 minuty na potwierdzenie.
  {:else if sending}Podaj hasło drugiej karty testowej i wskaż jej plik .ipicard. Przed podpisem sprawdź oba adresy.
  {:else if transferred}Kontrakt v2 potwierdził transfer. Na drugim urządzeniu wczytaj aktualizację z „Kopie → Eksportuj historię NFT”.
  {:else if token.rehearsal === "passed"}Kontrakt v2 potwierdził właściciela w lokalnej symulacji. Nic nie trafiło do sieci.
  {:else}Projekt dla ipi-virtual-lab-1. NFT nie zostało wyemitowane w sieci.{/if}
</p>
<div id="result">
  <div class="preview">
    {#if preview}<img id="art" src={preview} alt="Grafika NFT" {onerror} />{/if}
    <div><strong id="nftName" dir="auto">{token.name}</strong><code id="nftId">{token.tokenId}</code></div>
  </div>
  {#if !sending}
    <div id="ownership">
      <div class="row"><p>Obecny właściciel</p><small id="count">Transfery {count} / 64</small></div>
      <code id="owner">{token.owner}</code>
      {#if count}
        <details id="history"><summary>Historia właścicieli</summary>
          <ol id="owners">{#each token.owners as address, i}
            <li>{i ? "Transfer " + i : "Pierwszy właściciel"}<code>{address}</code></li>
          {/each}</ol>
        </details>
      {/if}
      <p>Folder pakietu</p><code id="directory" dir="auto">{token.directory}</code>
      <details id="files"><summary>Pliki i metadane</summary>
        <p>Adres metadanych</p><code id="uri">{token.tokenUri}</code>
        <p>Plik <b>private/token.ipi</b> zawiera zaszyfrowany klucz NFT. Nie udostępniaj go. W folderze <b>public</b> są grafika, metadane i dowód do emisji.</p>
      </details>
      <p id="limits" class:notice={missing}>
        {#if missing}Brak historii w tym profilu. Widać pierwszego właściciela. Jeśli NFT było już przekazywane, przywróć historię przed transferem.
        {:else if count >= 64}Osiągnięto limit 64 transferów próbnych.
        {:else}Historia transferów jest zapisana tylko w lokalnym profilu laboratorium.{/if}
        {#if token.rehearsal === "disabled"} Tryb plików. Transfer wymaga uruchomienia z kontraktem.{/if}
      </p>
      {#if transferred}
        <Button id="switch" class="primary" disabled={busy} onclick={() => run({ action: "close" })}>Otwórz kartę odbiorcy</Button>
      {:else}
        {#if token.rehearsal === "passed" && count < 64}
          <Button id="send" class="primary" disabled={busy} onclick={destination}>{@html icon("send-card")} Przekaż NFT</Button>
        {/if}
        <Button id="again" class="secondary" disabled={busy} onclick={again}>Przygotuj kolejne NFT</Button>
      {/if}
    </div>
  {/if}
  <form id="destination" autocomplete="off" hidden={!sending || !!review} onsubmit={submit}>
    <label>Hasło drugiej karty testowej
      <input id="recipientPassword" bind:this={recipient} type="password" name="recipient" maxlength="256" autocomplete="off" required disabled={busy} />
    </label>
    <small>Używaj własnych kart testowych. Nie proś nikogo o hasło.</small>
    <Button type="submit" class="primary" disabled={busy}>Wybierz kartę odbiorcy</Button>
  </form>
  <form id="review" autocomplete="off" hidden={!review} onsubmit={submit}>
    <div class="party"><strong id="fromName" dir="auto">Od · {active.name}</strong><code id="fromAddress">{active.address}</code></div>
    <div class="party"><strong id="toName" dir="auto">Do · {review?.recipient.name ?? ""}</strong><code id="toAddress">{review?.recipient.address ?? ""}</code></div>
    <div class="pair">
      <label>Hasło nadawcy<input id="senderPassword" name="sender" type="password" maxlength="256" autocomplete="off" required disabled={busy} bind:this={sender} /></label>
      <label>Hasło NFT<input id="objectPassword" name="nft" type="password" maxlength="256" autocomplete="off" required disabled={busy} /></label>
    </div>
    <Button type="submit" class="primary" disabled={busy}>Podpisz i przekaż NFT</Button>
  </form>
  {#if sending}<Button id="cancel" class="secondary" disabled={busy} onclick={cancel}>Anuluj transfer</Button>{/if}
</div>
