<script lang="ts">
  import { Button, Input } from "rom-ui/controls";
  import { openPortfolio, type PortfolioResult, type ResolvedPortfolioEntry } from "./portfolio-accounts";
  import { downloadPortfolio, MAX_PORTFOLIO_BACKUP_BYTES } from "./portfolio-backup";
  import "./portfolio-transfer.css";

  const { owner, onMerged }: { owner: string; onMerged: (result: PortfolioResult) => void } = $props();
  let reviewed: { text: string; snapshot: string | null } | undefined;
  let details: HTMLDetailsElement;
  let input = $state<HTMLInputElement | null>(null);
  let fileName = $state("");
  let status = $state("");
  let rows = $state.raw<ResolvedPortfolioEntry[]>([]);
  const additions = $derived(rows.filter(row => !row.existing).length);
  let revision = 0;

  function active() {
    return details?.isConnected && details.open;
  }

  function reset() {
    revision++;
    rows = [];
    reviewed = undefined;
    fileName = "";
    status = "";
  }

  function session() {
    const card = owner;
    const generation = revision;
    return openPortfolio(card, () => active() && generation === revision && card === owner);
  }

  async function download() {
    if (!active()) return;
    reset();
    const request = revision;
    try {
      const list = await session()({ operation: "export" });
      if (!list.entries.length) status = "Add a network or token to Overview before downloading a list.";
      else downloadPortfolio(list.file!);
    } catch {
      if (active() && request === revision) status = "Could not prepare the account list for download.";
    }
  }

  async function preview() {
    const file = input?.files?.[0];
    reset();
    if (!file || !active()) return;
    if (file.size > MAX_PORTFOLIO_BACKUP_BYTES) {
      status = "Choose a JSON file no larger than 256 KiB.";
      return;
    }
    const request = revision;
    try {
      const text = await file.text();
      if (!active() || request !== revision) return;
      const { accounts, snapshot } = await session()({ operation: "preview", text });
      reviewed = { text, snapshot };
      rows = accounts;
      const count = additions;
      status = count ? `Review ${count} new ${count === 1 ? "entry" : "entries"}. Existing accounts will stay in Overview.`
        : "No new accounts in this file.";
    } catch {
      if (active() && request === revision) status = "Cannot read this list. Choose a valid account list for the current card.";
    }
  }

  async function merge() {
    if (!active() || !reviewed || !additions) return;
    const request = revision;
    try {
      const list = await session()({ operation: "merge", text: reviewed.text }, reviewed.snapshot);
      reset();
      onMerged(list);
    } catch {
      if (active() && request === revision) status = "Could not save the combined account list on this computer.";
    }
  }
</script>

<details class="portfolio-transfer" bind:this={details} ontoggle={() => { if (!details.open) reset(); }}>
  <summary>Transfer account list</summary>
  <p>Move your Overview list to another computer using the same card. The unencrypted JSON file
    reveals selected networks and token contracts. It cannot restore keys or funds.</p>
  <div class="inline-actions">
    <Button variant="secondary" class="button secondary" id="portfolio-export" onclick={download}>Download list</Button>
    <Button variant="secondary" class="button secondary" id="portfolio-import"
      onclick={() => { if (active()) { reset(); input?.click(); } }}>Import list</Button>
    <Input type="file" id="portfolio-file" accept=".json,application/json" hidden bind:ref={input} bind:value={fileName} onchange={preview} />
  </div>
  <p role="status">{status}</p>
  {#if rows.length}
    <ul aria-label="Accounts in this file">
      {#each rows as row}
        <li>
          {row.symbol} · {row.network}{row.custom ? " · Unverified token · Balance only" : ""}{row.existing ? " · Already in Overview" : ""}
          {#if row.entry.contract}<code>{row.entry.contract}</code>{/if}
        </li>
      {/each}
    </ul>
  {/if}
  {#if additions}<Button class="button primary" id="portfolio-merge" onclick={merge}>Merge into Overview</Button>{/if}
</details>
