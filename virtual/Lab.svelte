<script lang="ts">
  import { tick } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import { cardTraces, icon } from "../src/icons.js";
  import type { Account, Request, Review, Token } from "./api.js";
  import type { PilotResult } from "./pilot-api.js";
  import PilotPanel from "./PilotPanel.svelte";
  import Ownership from "./Ownership.svelte";

  type Panel = Exclude<PilotResult, { view: "cancelled" }> | { view: "copies" | "failed" };
  let panel = $state.raw<Panel>();
  let active = $state.raw<Account>();
  let contract = $state(false), existing = $state(false), busy = $state(false);
  let name = $state(""), tokenId = $state(""), files = $state<FileList>();
  let token = $state.raw<Token>(), review = $state.raw<Review>();
  let image = $state.raw<Uint8Array>();
  let sending = $state(false), transferred = $state(false);
  let message = $state(""), warning = $state(false);
  let form: HTMLFormElement;

  const vault = $derived(panel && ["list", "group", "group-preview", "review", "failed"].includes(panel.view));
  const [title, lead, submit] = $derived(active
    ? existing
      ? ["Sprawdź pakiet NFT", "Podaj hasło NFT i wskaż folder zawierający private i public. Sprawdzimy grafikę, podpisy i aktualnego właściciela w tym profilu.", "Wybierz folder NFT"]
      : ["Wirtualne NFT", "Przygotuj klucz .ipi i dowód emisji dla tej karty. Użyj innego hasła niż do karty. Pakiet pozostanie offline.", "Utwórz pakiet NFT"]
    : existing
      ? ["Otwórz kartę", "Podaj hasło i wybierz plik .ipicard. Aplikacja lokalnie sprawdzi podpis karty.", "Wybierz plik .ipicard"]
      : ["Wirtualna karta", "Utwórz adres IPI i zapisz zaszyfrowany klucz w pliku .ipicard. Po otwarciu karty możesz tworzyć NFT, łączyć karty w Vault i zarządzać kopiami.", "Utwórz i zapisz kartę"]);

  function status(text = "", failed = false) {
    message = text;
    warning = failed;
  }

  function clearFields() {
    for (const field of form.querySelectorAll<HTMLInputElement>('input[type="password"]')) field.value = "";
    name = tokenId = "";
    files = new DataTransfer().files;
  }

  function reset(open: boolean, screen?: Panel) {
    clearFields();
    panel = screen;
    existing = open;
    token = image = review = undefined;
    sending = transferred = false;
    tokenId = active && !open ? "ipi-" + crypto.randomUUID().replaceAll("-", "").slice(0, 16) : "";
    status();
  }

  async function switchPanel(open: boolean, screen?: Panel) {
    if (busy) return;
    if (panel && ["review", "preview", "group-preview"].includes(panel.view)) {
      busy = true;
      try {
        const reply = await window.virtualWallet.run({ action: "pilot", op: "clear" });
        if (reply.kind !== "pilot" || reply.result.view !== "cancelled") throw new Error();
      } catch {
        status("Nie udało się anulować podglądu. Zamknij kartę.", true);
        return;
      } finally { busy = false; }
    }
    reset(open, screen);
  }

  async function run(request: Request) {
    if (busy) return;
    busy = true;
    status("Trwa operacja…");
    try {
      const reply = await window.virtualWallet.run(request);
      status();
      if (request.action === "cancel") {
        sending = false;
        review = undefined;
      } else if (reply.kind === "error") {
        if (request.action === "pilot") {
          if (request.op === "restore") reset(false, { view: "copies" });
          if (request.op === "sign" || request.op === "apply-group" || request.op === "clear") reset(false, { view: "failed" });
        }
        if (request.action === "transfer") review = undefined;
        status(reply.message, true);
      } else if (reply.kind === "pilot") {
        if (reply.result.view === "cancelled") status("Anulowano wybór pliku lub folderu.");
        else reset(false, reply.result);
      } else if (reply.kind === "cancelled") {
        status("Anulowano. Hasło zostało wyczyszczone z formularza.");
      } else if (reply.kind === "closed") {
        active = undefined;
        contract = false;
        reset(transferred);
      } else if (reply.kind === "card") {
        const opened = existing;
        active = reply.account;
        contract = reply.contract;
        reset(false);
        status(opened ? "Karta otwarta. Podpis poprawny." : "Karta zapisana. Podpis poprawny.");
      } else if (reply.kind === "token") {
        clearFields();
        token = reply.token;
        image = reply.image;
        if (token.rehearsal === "failed") status("Kontrakt v2 nie potwierdził aktualnego stanu. Pliki pozostały na dysku.", true);
      } else if (reply.kind === "review") {
        review = reply.review;
      } else if (reply.kind === "transferred" && token) {
        token = { ...token, owner: reply.owner, owners: [...token.owners, reply.owner] };
        review = undefined;
        transferred = true;
        sending = false;
      }
    } catch {
      if (request.action === "transfer") {
        reset(true);
        status("Nie odebrano wyniku. Sprawdź pakiet przed kolejną próbą.", true);
      } else status("Nie udało się dokończyć operacji.", true);
    } finally {
      busy = false;
    }
  }

  async function issue(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const password = form.querySelector<HTMLInputElement>("#password")!;
    const confirm = form.querySelector<HTMLInputElement>("#confirm")!;
    const secret = password.value, matches = secret === confirm.value;
    password.value = confirm.value = "";
    if (!secret.trim() || Array.from(secret).length < 12 || Array.from(secret).length > 128) {
      return status("Hasło musi mieć od 12 do 128 znaków.", true);
    }
    if (existing) return run({ action: active ? "check" : "open", password: secret });
    if (!matches) return status("Hasła się różnią. Wpisz je ponownie.", true);
    const label = name.trim();
    if (!label || (active ? new TextEncoder().encode(label).length > 128 : Array.from(label).length > 40)) {
      return status(active ? "Nazwa NFT powinna mieć od 1 do 128 bajtów UTF-8." : "Nazwa karty powinna mieć od 1 do 40 znaków.", true);
    }
    if (!active) return run({ action: "create", name: label, password: secret });
    const file = files?.[0];
    if (file && (!file.size || file.size > 1048576)) return status("Wybierz PNG o rozmiarze do 1 MiB.", true);
    busy = true;
    try {
      const png = file && new Uint8Array(await file.arrayBuffer());
      busy = false;
      await run({ action: "prepare", name: label, tokenId, image: png, password: secret });
    } catch {
      busy = false;
      status("Nie udało się wczytać pliku.", true);
    }
  }

  async function destination() {
    sending = true;
    status();
    await tick();
    document.getElementById("recipientPassword")?.focus();
  }
</script>

<header>
  <div class="brand"><span class="ipi-mark"></span>IPI Wallet<span class="divider"></span><span class="label">Laboratorium</span></div>
  <span class="offline">Tryb offline</span>
</header>
<main>
  <aside>
    <div class="card">
      <div class="row"><strong>IPI</strong><span>WIRTUALNA</span></div>
      <div id="traces">{@html cardTraces("ipi")}</div>
      <div class="row bottom"><b id="cardName" dir="auto">{active?.name || name.trim() || "Twoja karta"}</b><span id="suffix">{active ? "…" + active.address.slice(-6) : ".ipicard"}</span></div>
    </div>
    {#if active}
      <div id="identity">
        <div class="row"><strong>{@html icon("check")} Podpis sprawdzony</strong><Button id="close" disabled={busy} onclick={() => run({ action: "close" })}>Zamknij kartę</Button></div>
        <p>Adres otwartej karty</p><code id="address">{active.address}</code>
      </div>
    {/if}
    <div class="safety">
      <strong>{@html icon("security")} Tylko do testów</strong>
      <p>Kto skopiuje plik i pozna hasło, może użyć klucza. Karta programowa nie ma ochrony sprzętowej. Nie wysyłaj na nią środków.</p>
      <p>Zachowaj prywatną kopię plików i osobno hasła. Aplikacja nie odzyska utraconych kluczy.</p>
    </div>
  </aside>
  <section>
    <nav aria-label="Wybór operacji" hidden={sending}>
      <Button id="first" disabled={busy} aria-pressed={!panel && !existing} onclick={() => switchPanel(false)}>{active ? "Nowe NFT" : "Nowa karta"}</Button>
      <Button id="second" disabled={busy} aria-pressed={!panel && existing} onclick={() => switchPanel(true)}>{active ? "Otwórz NFT" : "Otwórz kartę"}</Button>
      {#if active && contract}
        <Button id="vault" disabled={busy} aria-pressed={!!vault} onclick={() => run({ action: "pilot", op: "list" })}>Vault</Button>
        <Button id="copies" disabled={busy} aria-pressed={!!panel && !vault} onclick={() => switchPanel(false, { view: "copies" })}>Kopie</Button>
      {/if}
    </nav>
    {#if active && panel}
      {#key panel}<PilotPanel screen={panel} account={active.address} {busy} send={run} copies={() => switchPanel(false, { view: "copies" })} />{/key}
    {:else if active && token && image}
      <Ownership {token} {active} {review} {image} {existing} {sending} {transferred} {busy} {run} {destination}
        again={() => reset(false)} onerror={() => status("Nie udało się wyświetlić grafiki. Dane pakietu są dostępne powyżej.", true)} />
    {:else}
      <h1 id="title">{title}</h1>
      <p class="lead" id="lead">{lead}</p>
    {/if}
    <form id="issue" autocomplete="off" hidden={!!token || !!panel} bind:this={form} onsubmit={issue}>
      <label for="name" id="nameField" hidden={existing}><span id="nameLabel">{active ? "Nazwa NFT" : "Nazwa karty"}</span>
        <Input type="text" id="name" required dir="auto" bind:value={name} maxlength={active ? 128 : 80}
          placeholder={active ? "np. Pierwsza edycja" : "np. Karta testowa A"} disabled={existing || busy} />
      </label>
      <div id="details" hidden={!active || existing}>
        <label for="tokenId">Identyfikator NFT
          <Input id="tokenId" type="text" maxlength={128} pattern={"[a-zA-Z0-9._:\\-]{1,128}"} required bind:value={tokenId} disabled={!active || existing || busy} />
        </label>
        <label for="image">Grafika PNG <small>do 1 MiB i 4096 × 4096 px</small>
          <span class="upload"><span>Wybierz plik</span><span id="fileName">{files?.[0]?.name || "Domyślna ikona IPI Wallet"}</span>
            <Input type="file" id="image" accept=".png,image/png" bind:files disabled={!active || existing || busy} />
          </span>
        </label>
      </div>
      <div id="passwords">
        <label>{active ? "Hasło NFT" : "Hasło karty"}
          <input id="password" type="password" autocomplete="off" placeholder="12–128 znaków" maxlength="256" disabled={busy} required />
        </label>
        <label id="confirmation" hidden={existing}>Powtórz hasło
          <input id="confirm" type="password" autocomplete="off" maxlength="256" disabled={existing || busy} required />
        </label>
      </div>
      <Button type="submit" class="primary" id="submit" disabled={busy}>{@html icon(active ? "nfts" : "cards")}{submit}</Button>
    </form>
    <div id="status" role="status" aria-live="polite" class:warning>{message}</div>
  </section>
</main>
