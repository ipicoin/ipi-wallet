import "./portfolio-transfer.css";
import type { AssetCatalog } from "../electron/evm-types";
import { readPortfolio, resolvePortfolioEntry, savePortfolio, type PortfolioEntry } from "./portfolio-accounts";
import { exportPortfolio, importPortfolio, MAX_PORTFOLIO_BACKUP_BYTES } from "./portfolio-backup";

const key = (entry: PortfolioEntry) => entry.networkKey + ":" + (entry.contract?.toLowerCase() ?? "");

export function bindPortfolioTransfer(host: HTMLElement, owner: string, catalog: AssetCatalog, onMerged: () => void): void {
  const details = document.createElement("details");
  details.className = "portfolio-transfer";
  details.innerHTML = `<summary>Transfer account list</summary>
    <p>Move your Overview list to another computer using the same card. The unencrypted JSON file
      reveals selected networks and token contracts. It cannot restore keys or funds.</p>
    <div class="inline-actions">
      <button type="button" class="button secondary" id="portfolio-export">Download list</button>
      <button type="button" class="button secondary" id="portfolio-import">Import list</button>
      <input type="file" id="portfolio-file" accept=".json,application/json" hidden>
    </div>
    <p role="status"></p>
    <ul hidden aria-label="Accounts in this file"></ul>
    <button type="button" class="button primary" id="portfolio-merge" hidden>Merge into Overview</button>`;
  host.append(details);
  const fileInput = details.querySelector<HTMLInputElement>("#portfolio-file")!;
  const status = details.querySelector<HTMLElement>("[role=status]")!;
  const preview = details.querySelector("ul")!;
  const merge = details.querySelector<HTMLButtonElement>("#portfolio-merge")!;
  const active = () => details.isConnected && details.open;
  let revision = 0;
  function reset() {
    revision++;
    preview.replaceChildren();
    preview.hidden = merge.hidden = true;
    merge.onclick = null;
    fileInput.value = "";
    status.textContent = "";
  }
  details.ontoggle = () => { if (!details.open) reset(); };
  details.querySelector<HTMLButtonElement>("#portfolio-export")!.onclick = () => {
    if (!active()) return;
    reset();
    try {
      const entries = readPortfolio(owner);
      if (!entries.length) {
        status.textContent = "Add a network or token to Overview before downloading a list.";
        return;
      }
      const blob = new Blob([exportPortfolio(owner, entries)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "ipi-account-list.json";
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
      link.click();
    } catch { status.textContent = "Could not prepare the account list for download."; }
  };
  details.querySelector<HTMLButtonElement>("#portfolio-import")!.onclick = () => {
    if (!active()) return;
    reset();
    fileInput.click();
  };
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    reset();
    if (!file || !active()) return;
    const request = revision;
    const current = () => active() && request === revision;
    if (file.size > MAX_PORTFOLIO_BACKUP_BYTES) {
      status.textContent = "Choose a JSON file no larger than 256 KiB.";
      return;
    }
    try {
      const text = await file.text();
      if (!current()) return;
      const entries = importPortfolio(owner, text, catalog);
      const known = new Set(readPortfolio(owner).map(key));
      const additions = entries.filter(row => !known.has(key(row)));
      const rows = document.createDocumentFragment();
      for (const entry of entries) {
        const account = resolvePortfolioEntry(catalog, entry);
        if (!account) throw new Error("Unsupported account");
        const row = document.createElement("li");
        row.textContent = account.symbol + " · " + account.network +
          (account.custom ? " · Unverified token · Balance only" : "") +
          (known.has(key(entry)) ? " · Already in Overview" : "");
        if (account.entry.contract) {
          const contract = document.createElement("code");
          contract.textContent = account.entry.contract;
          row.append(contract);
        }
        rows.append(row);
      }
      preview.replaceChildren(rows);
      preview.hidden = false;
      if (!additions.length) {
        status.textContent = "No new accounts in this file.";
        return;
      }
      status.textContent = `Review ${additions.length} new ${additions.length === 1 ? "entry" : "entries"}. Existing accounts will stay in Overview.`;
      merge.hidden = false;
      merge.onclick = () => {
        if (!current()) return;
        try {
          const existing = readPortfolio(owner);
          const saved = new Set(existing.map(key));
          savePortfolio(owner, [...existing, ...additions.filter(row => !saved.has(key(row)))]);
        } catch {
          status.textContent = "Could not save the combined account list on this computer.";
          return;
        }
        reset();
        onMerged();
      };
    } catch {
      if (current()) status.textContent = "Cannot read this list. Choose a valid account list for the current card.";
    }
  };
}
