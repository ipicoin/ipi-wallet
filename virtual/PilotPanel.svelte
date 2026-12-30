<script lang="ts">
  import { onMount } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import { icon } from "../src/icons.js";
  import { groupLimit, invitationLimit, invitations } from "./invitations.js";
  import type { Group, GroupAction } from "./groups.js";
  import type { PilotRequest, PilotResult } from "./pilot-api.js";

  type Screen = Exclude<PilotResult, { view: "cancelled" }> | { view: "copies" | "failed" };
  const { screen, account, busy, send, copies }: {
    screen: Screen;
    account: string;
    busy: boolean;
    send: (action: PilotRequest) => Promise<void>;
    copies: () => void;
  } = $props();

  const events: Record<GroupAction, string> = {
    instantiate: "Utworzenie grupy", invite_card: "Zaproszenie karty", accept_invitation: "Przyjęcie zaproszenia",
    remove_card: "Odebranie dostępu", cancel_invitation: "Cofnięcie zaproszenia",
  };
  const actions: Record<GroupAction, [string, string]> = {
    instantiate: ["Utwórz Vault", "Ta karta będzie pierwszym członkiem grupy. Nowa grupa otrzyma własny adres testowy."],
    invite_card: ["Zaproś kartę", "Porównaj adres z drugą kartą. Po przyjęciu zaproszenia obie karty uzyskają takie same prawa."],
    accept_invitation: ["Dołącz do grupy", "Sprawdź adres z nadawcą zaproszenia. Każdy członek może dodać lub usunąć inne karty."],
    cancel_invitation: ["Anuluj zaproszenie", "Ta karta nie będzie mogła skorzystać z zaproszenia."],
    remove_card: ["Usuń kartę", "Karta straci dostęp do grupy. Znikną też wysłane przez nią zaproszenia."],
  };
  const forms = {
    "copy-card": ["Kopia karty", "Kopia daje takie same uprawnienia i zachowuje hasło oraz adres. Nie traktuj jej jako drugiej niezależnej karty."],
    full: ["Pełna kopia NFT", "Otwórz kartę obecnego właściciela. Wskaż folder pakietu i zapisz prywatny plik .ipibackup. Kartę zapisz osobno."],
    sync: ["Eksport historii", "Wybierz folder NFT. Drugie urządzenie potrzebuje kopii tego samego pakietu. Historia ujawnia adresy uczestników."],
    preview: ["Sprawdź plik", "Wskaż .ipibackup lub .ipisync. Przy synchronizacji wybierz też istniejący folder NFT. Najpierw zobaczysz podgląd."],
  };
  type Mode = keyof typeof forms;
  let mode = $state<Mode>();
  let address = $state("");
  function role(group?: Group) {
    if (!group) return "Brak grupy";
    return group.members.includes(account) ? "Pełny dostęp" : group.invitations.includes(account) ? "Zaproszenie" : "Brak dostępu";
  }

  const heading = $derived.by(() => {
    switch (screen.view) {
      case "failed": return ["Sprawdź grupę", "Wybierz grupę lub plik ponownie i sprawdź stan przed potwierdzeniem."];
      case "list": return ["Grupy kart", "Jeden Vault łączy karty tej samej osoby. Każda przyjęta karta ma pełne uprawnienia. Testujemy członkostwo bez środków."];
      case "group-preview": return ["Porównaj grupę", {
        new: "Nowa grupa na tym urządzeniu. Wczytanie pliku nie oznacza przyjęcia zaproszenia.",
        advance: "Plik zawiera nowe operacje. Sprawdź, kto zyska lub straci dostęp.",
        current: "Oba zapisy są identyczne. Możesz otworzyć lokalną grupę.",
        older: "Plik jest starszy. Możesz otworzyć nowszą wersję z tego urządzenia.",
        conflict: "Historie są rozbieżne. Import zablokowany. Porównaj operacje z drugim urządzeniem.",
      }[screen.data.status]];
      case "group": return ["Vault V2", screen.saved ? "Zapisano plik .ipivault. Przenieś go na drugie urządzenie i wybierz „Wczytaj grupę”."
        : screen.signed ? "Kontrakt v2 potwierdził zmianę w lokalnej grupie. Wyeksportuj aktualizację dla pozostałych urządzeń."
        : screen.group.members.includes(account) ? "Twoja karta ma pełne uprawnienia w tej grupie testowej."
        : screen.group.invitations.includes(account) ? "Ta karta ma zaproszenie do grupy." : "Ta karta nie jest członkiem grupy."];
      case "review": return actions[screen.review.action];
      case "copies": return mode ? forms[mode] : ["Kopie i synchronizacja", "Przenoś dane między swoimi urządzeniami za pomocą plików. Przechowuj kopie kluczy w prywatnym miejscu."];
      case "preview": {
        const { data } = screen;
        const text = {
          new: "Brak lokalnych transferów. Sprawdź właściciela przed importem.",
          advance: "Plik rozszerza lokalną historię o nowe transfery.",
          current: data.count ? "Obie historie są zgodne." : "Oba zapisy zawierają tylko emisję. Przed transferem sprawdź, czy na innym urządzeniu istnieje nowszy plik .ipisync.",
          older: "Plik jest starszy. Zachowano nowszą lokalną historię.",
          conflict: "Historie są rozbieżne. Pliki pozostaną bez zmian.",
        };
        return [screen.sync ? "Porównaj historię" : "Przywróć pakiet", text[data.status]];
      }
      case "restored": return [screen.sync ? "Historia uzupełniona" : "Pakiet przywrócony", "Wybierz „Otwórz NFT” i sprawdź pakiet kartą obecnego właściciela."];
      case "saved": case "card-copy": return [screen.view === "card-copy" ? "Kopia karty zapisana" : screen.sync ? "Historia zapisana" : "Kopia NFT zapisana", "Zapis zakończony. Plik pozostał na urządzeniu."];
    }
  });

  onMount(() => window.scrollTo(0, 0));

  function choose(next: Mode) {
    mode = next;
    window.scrollTo(0, 0);
  }

  function review(change: GroupAction, address = "") {
    if (!busy) void send({ action: "pilot", op: "review", change, address });
  }

  function submit(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    const form = event.currentTarget;
    if (busy || !form.isConnected) return;
    const password = form.querySelector("input")!.value;
    form.reset();
    if (screen.view === "review") void send({ action: "pilot", op: "sign", id: screen.review.id, password });
    else if (screen.view === "preview") void send({ action: "pilot", op: "restore", id: screen.id, password });
    else if (screen.view === "copies" && mode) {
      void send(mode === "preview" || mode === "copy-card" ? { action: "pilot", op: mode, password }
        : { action: "pilot", op: "export", mode, password });
    }
  }
</script>

{#snippet field(name: string, value: string)}
  <div class="pilot-field"><small>{name}</small><code>{value}</code></div>
{/snippet}

{#snippet option(id: string, glyph: Parameters<typeof icon>[0], title: string, subtitle: string, select: () => void)}
  <Button {id} class="choice" size="content" variant="ghost" disabled={busy} onclick={select}>
    <i>{@html icon(glyph)}</i><span><strong>{title}</strong><small>{subtitle}</small></span><i>{@html icon("arrow")}</i>
  </Button>
{/snippet}

{#snippet passwordForm(label: string, action: string)}
  <form autocomplete="off" onsubmit={submit}>
    <label>{label}<input type="password" id="pilotPassword" autocomplete="off" required maxlength={256} disabled={busy} /></label>
    <Button type="submit" class="primary" id="pilotConfirm" disabled={busy}>{action}</Button>
  </form>
{/snippet}

<h1 id="title">{heading[0]}</h1>
<p class="lead" id="lead">{heading[1]}</p>
<div id="pilotPanel">
  {#if screen.view === "list"}
    {@render option("newVault", "plus", "Utwórz Vault", "Zacznij od otwartej karty", () => review("instantiate"))}
    {@render option("openVault", "vault", "Wczytaj grupę", "Zaproszenie lub aktualizacja z pliku .ipivault", () => send({ action: "pilot", op: "open" }))}
    <h2>Grupy na tym urządzeniu · {screen.groups.length}</h2>
    {#each screen.groups as group, i}
      {@const name = group.members.includes(account) ? "Aktywna karta" : "Zaproszenie"}
      {@render option("group-" + i, "cards", name + " · " + group.members.length + " w grupie", group.vault,
        () => send({ action: "pilot", op: "local", vault: group.vault }))}
    {:else}
      <p>Ta karta nie należy jeszcze do żadnej lokalnej grupy.</p>
    {/each}
  {:else if screen.view === "group-preview"}
    {@const { incoming, local, common, status, sha256, id } = screen.data}
    {@const update = status === "advance" || status === "new"}
    {@render field("Adres grupy testowej", incoming.vault)}
    <h2>Twoja karta · urządzenie → plik</h2>
    <p id="vaultRole">{role(local)} → {role(incoming)}</p>
    <p>Operacje · {local?.history.length ?? 0} → {incoming.history.length} · wspólne {common}</p>
    <p>Aktywne karty · {local?.members.length ?? 0} → {incoming.members.length}</p>
    <p>Zaproszenia · {local?.invitations.length ?? 0} → {incoming.invitations.length}</p>
    {#each [incoming, local] as version, side}
      {#if version && version.history.length > common}
        <details open={version.history.length - common <= 4}>
          <summary>{side ? "Tylko na urządzeniu" : "Tylko w pliku"} · {version.history.length - common}</summary>
          {#each version.history.slice(common) as row}
            {@render field(row.id + " · " + events[row.action], row.address ?? row.controller)}
            {#if row.address && row.address !== row.controller}
              {@render field("Podpisano kartą", row.controller)}
            {/if}
          {/each}
        </details>
      {/if}
    {/each}
    {@render field("SHA-256 pliku · porównaj z eksportem", sha256)}
    {#if id}
      <Button id="applyVault" class="primary" disabled={busy} onclick={() => send({ action: "pilot", op: "apply-group", id })}>
        {update ? (local ? "Dopisz operacje" : "Wczytaj grupę") : "Otwórz lokalną grupę"}
      </Button>
    {/if}
  {:else if screen.view === "group"}
    {@const group = screen.group}
    {@const member = group.members.includes(account)}
    {@const offers = invitations(group, account)}
    {@const full = offers.remaining <= 0}
    {@render field("Adres grupy testowej", group.vault)}
    {#if screen.saved}{@render field("SHA-256 wyeksportowanego pliku", screen.saved)}{/if}
    {#if member}
      <p id="inviteCount">Otwarte zaproszenia z tej karty · {offers.own} / {invitationLimit}</p>
    {/if}
    {#each [group.members, group.invitations] as people, index}
      {@const pending = index === 1}
      {#if people.length}<h2>{pending ? "Zaproszenia" : "Aktywne karty"} · {people.length}</h2>{/if}
      {#each people as person, i}
        <div class="pilot-field">
          <small>{person === account ? "Otwarta karta" : "Karta " + (i + 1)}</small><code>{person}</code>
          {#if pending && offers.issuers.get(person) === account}<small>Twoje zaproszenie</small>{/if}
          {#if !full && member && (pending || people.length > 1)}
            <Button class="minor" variant="ghost" id={(pending ? "revoke-" : "remove-") + i} disabled={busy}
              onclick={() => review(pending ? "cancel_invitation" : "remove_card", person)}>{pending ? "Cofnij" : "Usuń"}</Button>
          {/if}
        </div>
      {/each}
    {/each}
    {#if full}
      <p>Osiągnięto limit {groupLimit} operacji w grupie testowej.</p>
    {:else if group.invitations.includes(account)}
      <Button id="acceptVault" class="primary" disabled={busy} onclick={() => review("accept_invitation")}>{actions.accept_invitation[0]}</Button>
    {:else if member && offers.remaining === 1}
      <p class="notice">Została jedna operacja. Nowe zaproszenie wymaga dwóch miejsc w historii, po jednym na wysłanie i przyjęcie.</p>
    {:else if member && offers.own >= invitationLimit}
      <p class="notice">Limit zaproszeń tej karty został wyczerpany. Cofnij jedno ze swoich zaproszeń lub zaczekaj na przyjęcie.</p>
    {:else if member}
      <form onsubmit={event => { event.preventDefault(); review("invite_card", address.trim()); }}>
        <Input id="inviteAddress" placeholder="Wklej adres ipi1… lub wybierz plik" autocomplete="off"
          maxlength={64} aria-label="Adres zapraszanej karty" disabled={busy} bind:value={address} />
        <Button type="submit" id="inviteVault" class="primary" disabled={busy}>{address.trim() ? "Zaproś kartę" : "Zaproś z pliku .ipicard"}</Button>
      </form>
    {/if}
    <details>
      <summary>Historia grupy · {group.history.length} / {groupLimit}</summary>
      {#each group.history.slice().reverse() as row}
        {@render field(row.id + " · " + events[row.action], row.controller)}
        {#if row.address && row.address !== row.controller}{@render field("Wybrana karta", row.address)}{/if}
      {/each}
    </details>
    <Button id="saveVault" class="secondary" variant="secondary" disabled={busy} onclick={() => send({ action: "pilot", op: "save" })}>Eksportuj grupę .ipivault</Button>
  {:else if screen.view === "review"}
    {@render field("Adres grupy testowej", screen.review.vault)}
    {@render field("Podpisująca karta", account)}
    {#if screen.review.inviter}
      <div class="pilot-field"><small>Karta zapraszająca</small><code id="inviter">{screen.review.inviter}</code></div>
    {/if}
    {#if screen.review.address}{@render field("Wybrana karta", screen.review.address)}{/if}
    <p class="notice">Sprawdź adresy. Potwierdzenie jest ważne przez 3 minuty.</p>
    {@render passwordForm("Hasło otwartej karty", "Podpisz i potwierdź")}
  {:else if screen.view === "copies"}
    {#if mode}
      {@render passwordForm(mode === "copy-card" ? "Hasło karty" : "Hasło NFT",
        mode === "copy-card" ? "Zapisz kopię karty" : mode === "preview" ? "Wybierz plik i sprawdź" : "Wybierz folder NFT")}
      <Button id="copiesBack" class="secondary" variant="secondary" disabled={busy} onclick={copies}>Wróć</Button>
    {:else}
      {@render option("copyCard", "cards", "Kopia karty", "Drugi egzemplarz zaszyfrowanego pliku .ipicard", () => choose("copy-card"))}
      {@render option("copyNft", "nfts", "Pełna kopia NFT", "Zaszyfrowany klucz obiektu, grafika i historia", () => choose("full"))}
      {@render option("copySync", "refresh", "Eksportuj historię NFT", "Plik .ipisync bez kluczy dla drugiego urządzenia", () => choose("sync"))}
      {@render option("loadBackup", "receive-card", "Wczytaj kopię lub historię", "Sprawdź właściciela i porównaj zapisy przed importem", () => choose("preview"))}
      <p>Grupy kart przeniesiesz z zakładki Vault przez plik .ipivault.</p>
    {/if}
  {:else if screen.view === "preview"}
    {@const data = screen.data}
    {@render field("Nazwa i identyfikator", data.name + " · " + data.tokenId)}
    {@render field("Właściciel według pliku", data.owner)}
    {@render field("Liczba transferów", "Na urządzeniu " + data.localCount + " → W pliku " + data.count)}
    {#if data.status !== "older" && data.status !== "conflict" && !(screen.sync && data.status === "current")}
      <small>Podgląd jest ważny przez 3 minuty.</small>
      {@render passwordForm("Powtórz hasło NFT", screen.sync ? "Uzupełnij historię" : "Przywróć do nowego folderu")}
    {/if}
    <Button id="cancelRestore" class="secondary" variant="secondary" disabled={busy} onclick={copies}>Wróć do kopii</Button>
  {:else if screen.view === "card-copy" || screen.view === "saved" || screen.view === "restored"}
    {@render field(screen.view === "restored" ? "Folder pakietu" : "Plik", screen.path)}
    {#if screen.view !== "card-copy"}{@render field("Liczba transferów", String(screen.count))}{/if}
    <Button id="copyAgain" class="secondary" variant="secondary" disabled={busy} onclick={copies}>Wróć do kopii</Button>
  {/if}
  {#if screen.view === "group" || screen.view === "group-preview" || screen.view === "review" || screen.view === "failed"}
    <Button id="backVault" class="secondary" variant="secondary" disabled={busy} onclick={() => send({ action: "pilot", op: "list" })}>Wróć do grup</Button>
  {/if}
</div>
