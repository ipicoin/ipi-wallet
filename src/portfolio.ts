import type { AssetCatalog } from "../electron/evm-types";
import { NATIVE_COINS } from "../electron/native-coins";
import { bindAssets } from "./assets";
import { escapeHtml as html } from "./format";
import { catalogIcon, icon } from "./icons";
import {
  type PortfolioEntry, type ResolvedPortfolioEntry, readPortfolio, resolvePortfolioEntry, savePortfolio,
} from "./portfolio-accounts";
import { bindPortfolioTransfer } from "./portfolio-transfer";

function identifier(entry: PortfolioEntry): string {
  return entry.networkKey + (entry.contract ? ":" + entry.contract.toLowerCase() : "");
}

const short = (value: string) => value.slice(0, 8) + "…" + value.slice(-6);

function mark({ entry, custom }: ResolvedPortfolioEntry): string {
  if (!entry.contract && entry.networkKey === "xrp") return catalogIcon("xrp");
  if (!entry.contract && entry.networkKey === "evm-137") return catalogIcon("polygon");
  if (entry.networkKey === "evm-1" && !custom) {
    if (entry.contract === "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48") return catalogIcon("usdc");
    if (entry.contract === "0xdAC17F958D2ee523a2206206994597C13D831ec7") return catalogIcon("usdt");
  }
  return `<span aria-hidden="true" class="asset-icon additional">${icon(entry.contract ? "token" : "assets")}</span>`;
}

export const accountListHeader = `
  <div class="account-list-heading">
    <h2>Card accounts</h2>
    <button type="button" class="text-button" id="open-assets" aria-expanded="false" aria-controls="account-editor">
      ${icon("plus")} Add account
    </button>
  </div>
  <input id="filter-accounts" type="search" aria-label="Filter card accounts" placeholder="Find an account or token" autocomplete="off" hidden>
  <div class="portfolio-status" role="status"></div>`;

// All callbacks are scoped to one mounted Overview. A card change detaches
// its grid before the next status read, invalidating pending lookups and edits.
export function bindPortfolio(
  grid: HTMLElement, owner: string | null, profiles: Record<"ethereum" | "bitcoin", ChainAccountStatus>,
  connected: boolean, openCard: () => void,
) {
  const api = window.ipiDesktop.assets;
  const list = grid.querySelector<HTMLElement>(".asset-list")!;
  const editor = grid.querySelector<HTMLElement>("#account-editor")!;
  const add = list.querySelector<HTMLButtonElement>("#open-assets")!;
  const filter = list.querySelector<HTMLInputElement>("#filter-accounts")!;
  const status = list.querySelector<HTMLElement>(".portfolio-status")!;
  const extras = list.querySelector<HTMLElement>("[data-added-accounts]")!;
  const transfer = list.querySelector<HTMLElement>("[data-transfer-list]")!;
  const select = document.querySelector<HTMLSelectElement>("#asset-select")!;
  const baseAsset = select.value;
  const content = grid.closest<HTMLElement>(".content")!;
  const checked = new Map<string, { amount: string; time: string }>();
  const rows = new Map<string, HTMLButtonElement>();
  let catalog: AssetCatalog;
  let catalogPromise: Promise<AssetCatalog> | undefined;
  let records: PortfolioEntry[] = [];

  async function loadCatalog() {
    catalogPromise ??= api.catalog();
    try {
      catalog = await catalogPromise;
      if (!catalog.evm.length) throw new Error("Missing catalogue");
    } catch {
      catalogPromise = undefined;
      throw new Error("Account list unavailable. Try again in the desktop wallet.");
    }
  }

  function applyFilter() {
    const term = filter.value.trim().toLowerCase();
    let matches = 0;
    for (const button of list.querySelectorAll<HTMLButtonElement>(".asset-row")) {
      button.hidden = !!term && !(button.textContent + " " + (button.dataset.portfolioKey ?? "")).toLowerCase().includes(term);
      if (!button.hidden) matches++;
    }
    status.textContent = matches ? "" : "No matching accounts.";
  }
  filter.oninput = applyFilter;

  function balanceRow(id: string) {
    const row = rows.get(id);
    const balance = checked.get(id);
    if (!row) return;
    row.querySelector("[data-amount]")!.textContent = balance?.amount ?? "— " + row.dataset.symbol;
    row.querySelector("[data-caption]")!.textContent = balance ? "Checked " + balance.time : row.dataset.hint!;
  }

  function addRow(item: ResolvedPortfolioEntry, parent?: HTMLButtonElement) {
    const { entry, name, symbol, network, custom } = item;
    const id = identifier(entry);
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.portfolioKey = id;
    button.className = "asset-row";
    button.setAttribute("aria-pressed", "false");
    const label = entry.contract ? symbol : name;
    const detail = entry.contract ? network + " · " + short(entry.contract) : "Mainnet";
    const hint = catalog.evm.find(row => entry.networkKey === "evm-" + row.chainId);
    const viewOnly = custom || hint?.transfers === false;
    const profile = NATIVE_COINS.find(coin => coin.id === entry.networkKey)?.profile ?? "ethereum";
    const evmAddress = hint && profiles.ethereum.initialized && profiles.ethereum.address;
    const state = !profiles[profile].initialized ? "Profile unavailable" : viewOnly ? "Balance only" : evmAddress ? short(evmAddress) : "View account";
    button.dataset.symbol = symbol;
    button.dataset.hint = state;
    button.innerHTML = `${mark(item)}
      <div><strong>${html(label)}</strong><small>${custom ? "Unverified · " : ""}${html(detail)}</small></div>
      <div><strong data-amount></strong><small data-caption></small></div>`;
    button.onclick = () => void open(item);
    if (parent) {
      button.classList.add("network-token");
      parent.after(button);
    } else extras.append(button);
    rows.set(id, button);
    balanceRow(id);
    const option = new Option(label + " · " + (entry.contract ? detail : symbol) + (custom ? " · Unverified" : ""), id);
    option.dataset.added = "";
    select.add(option);
    return button;
  }

  async function loadAddresses(ids: string[]) {
    if (!owner || !ids.length) return;
    const targets = ids.map(id => rows.get(id)!);
    const addresses: Record<string, string | undefined> = await api.nativeAddresses(owner, ids).catch(() => ({}));
    targets.forEach((button, i) => {
      if (!button.isConnected) return;
      const address = addresses[ids[i]];
      button.dataset.hint = address ? short(address) : "Address unavailable";
      balanceRow(ids[i]);
    });
  }

  function redraw() {
    if (!grid.isConnected || !owner) return;
    records = readPortfolio(owner);
    rows.clear();
    list.querySelectorAll("[data-portfolio-key]").forEach(button => button.remove());
    select.querySelectorAll("[data-added]").forEach(option => option.remove());
    const items = records.map(record => resolvePortfolioEntry(catalog, record)).filter(item => item !== null);
    const groups = new Map<string, HTMLButtonElement>();
    groups.set("evm-1", list.querySelector<HTMLButtonElement>('[data-asset="ethereum"]')!);
    for (const item of items) {
      if (item.entry.contract) continue;
      groups.set(item.entry.networkKey, addRow(item));
    }
    for (const item of items) {
      if (!item.entry.contract) continue;
      const parent = groups.get(item.entry.networkKey);
      const token = addRow(item, parent);
      if (parent) groups.set(item.entry.networkKey, token);
    }
    void loadAddresses(items.map(item => item.entry.networkKey).filter(id => !id.startsWith("evm-")));
    filter.value = "";
    filter.hidden = rows.size === 0;
    applyFilter();
    if (rows.size !== records.length) status.textContent = "Some saved accounts are unavailable in this version.";
    transfer.replaceChildren();
    bindPortfolioTransfer(transfer, owner, catalog, redraw);
  }

  function highlight(id?: string) {
    for (const button of list.querySelectorAll<HTMLButtonElement>(".asset-row")) {
      const active = (button.dataset.asset ?? button.dataset.portfolioKey) === (id ?? baseAsset);
      button.classList.toggle("selected", active);
      button.setAttribute("aria-pressed", String(active));
    }
  }

  function close(focus?: string) {
    editor.replaceChildren();
    editor.hidden = true;
    delete grid.dataset.mode;
    add.setAttribute("aria-expanded", "false");
    select.value = baseAsset;
    highlight();
    const button = (focus && rows.get(focus)) || add;
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: "nearest" });
  }

  async function open(initial?: ResolvedPortfolioEntry) {
    if (!grid.isConnected) return;
    const current = initial && identifier(initial.entry);
    grid.dataset.mode = initial ? "detail" : "add";
    highlight(current);
    editor.hidden = false;
    add.setAttribute("aria-expanded", String(!initial));
    editor.innerHTML = `<div class="account-editor-heading">
      <h2>${initial ? "Account details" : "Add account or token"}</h2>
      <button type="button" class="text-button" id="close-assets">${icon("close")} Close</button>
    </div><div role="alert" class="portfolio-error"></div><div id="assets">Loading…</div>`;
    const root = editor.querySelector<HTMLElement>("#assets")!;
    const error = editor.querySelector<HTMLElement>("[role=alert]")!;
    const dismiss = editor.querySelector<HTMLButtonElement>("#close-assets")!;
    dismiss.onclick = () => close(current);
    dismiss.focus({ preventScroll: true });
    content.scrollTop = 0;
    const has = (entry: PortfolioEntry) => rows.has(identifier(entry));
    let pending: { id: string; amount: string; time: string } | undefined;
    try {
      await loadCatalog();
      if (!root.isConnected) return;
      await bindAssets(root, owner, profiles, connected, openCard, {
        catalog, initial, has,
        checked(entry, amount, time) {
          if (!root.isConnected) return;
          const id = identifier(entry);
          if (!has(entry)) {
            pending = { id, amount, time };
            return;
          }
          checked.set(id, { amount, time });
          balanceRow(id);
        },
        clearChecks(entry) {
          if (!root.isConnected) return;
          pending = undefined;
          for (const id of entry ? [identifier(entry)] : checked.keys()) {
            checked.delete(id);
            balanceRow(id);
          }
        },
        change(entry, adding) {
          if (!owner || !root.isConnected || !resolvePortfolioEntry(catalog, entry)) return;
          const id = identifier(entry);
          try {
            const next = readPortfolio(owner).filter(row => identifier(row) !== id);
            if (adding) next.push(entry);
            savePortfolio(owner, next);
            if (adding && pending?.id === id) checked.set(id, pending);
            else checked.delete(id);
            redraw();
            close(adding ? id : undefined);
          } catch {
            error.textContent = "Could not save your accounts. Check local storage and try again.";
          }
        },
      });
      if (root.isConnected && !initial) root.querySelector<HTMLInputElement>("#network-search")?.focus({ preventScroll: true });
    } catch {
      if (root.isConnected) root.textContent = "Account details unavailable. Close this panel and try again.";
    }
  }

  add.onclick = () => {
    if (grid.dataset.mode === "add") close();
    else void open();
  };
  select.onchange = () => {
    const target = rows.get(select.value);
    if (target) target.click();
  };
  if (owner) {
    void loadCatalog().then(redraw).catch(() => {
      if (grid.isConnected) status.textContent = "Could not load additional accounts for this card.";
    });
  }
}
