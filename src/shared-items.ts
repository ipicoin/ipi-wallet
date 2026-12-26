import type { SharedAction, SharedBridge, SharedInventory, SharedItem, SharedStatus } from "../electron/shared-types";
import { escapeHtml as esc, formatIpi } from "./format";
import { icon } from "./icons";

const tabs: Record<SharedInventory, string> = {
  digital: "IPI Digital", market: "Marketplace", personal: "From card",
  physical: "Physical", personalPhysical: "Physical from card",
};
const filters = ["All", "Purchased", "Received", "Created", "Listed", "Unknown"] as const;
type Filter = typeof filters[number];

function origin({ acquisition }: SharedItem) {
  if (!acquisition) return "Unknown";
  if (acquisition.mint && acquisition.sender === acquisition.recipient) return "Created";
  return acquisition.price === null ? "Received" : "Purchased";
}

export async function detectImports(root: HTMLElement, api: SharedBridge, status: SharedStatus) {
  const sources: SharedInventory[] = status.physical ? ["personal", "personalPhysical"] : ["personal"];
  const results = await Promise.allSettled(sources.map(kind => api.page(status.card, status.vault!, kind)));
  if (!root.isConnected) return;
  const found = results.flatMap((r, i) => r.status === "fulfilled" && r.value.items.length
    ? [{ source: sources[i], count: r.value.items.length + (r.value.next ? "+" : "") }] : []);
  if (found.length) {
    root.innerHTML = `<div class="shared-warning">This card holds NFTs outside the wallet. Review which items to move into shared ownership.
      <div class="shared-actions">${found.map(({source, count}) =>
        `<button type="button" class="button" data-go="nfts" data-source="${source}">Review ${source === "personal" ? "digital" : "physical"} items (${count})</button>`).join("")}</div></div>`;
  } else if (results.some(r => r.status === "rejected")) {
    root.textContent = "Could not check the card for earlier NFTs. Try again in My NFTs.";
  } else root.replaceChildren();
}

function itemMarkup(item: SharedItem, kind: SharedInventory, status: SharedStatus) {
  const { listing, tokenId, purchase, acquisition } = item;
  const label = kind === "digital" || kind === "personal" ? origin(item) : null;
  const header = `<div class="shared-token">
    ${icon("nfts")}<div><code>${esc(tokenId)}</code>
      ${label ? `<span class="tag ${label === "Purchased" ? "green" : label === "Unknown" ? "muted" : ""}">${label}</span>` : ""}
      ${acquisition ? `<p>${acquisition.price ? formatIpi(acquisition.price) + " · " : ""}${esc(new Date(acquisition.timestamp).toLocaleDateString())} · Block ${esc(acquisition.height)}</p>` : ""}
      ${purchase && label !== "Purchased" ? `<p>Last wallet purchase · ${formatIpi(purchase.price)} · Block ${esc(purchase.height)}</p>` : ""}
      ${listing ? `<p>Listing #${esc(listing.listingId)} · ${formatIpi(listing.price)} · Expires at block ${esc(listing.expiresHeight)}</p>` : ""}
      ${kind === "market" && listing ? `<p>Seller <code>${esc(listing.seller)}</code></p>` : ""}
    </div>
  </div>`;
  if (kind === "personal") return `<label class="shared-pick"><input type="checkbox" name="token" value="${esc(tokenId)}">${header}</label>`;
  if (kind === "market" && listing) {
    const own = listing.seller === status.vault || listing.seller === status.card;
    return header + (own ? "<p>Your listing</p>" : '<button type="button" class="button primary" data-command="buy">Review purchase</button>');
  }
  if (kind !== "digital") return header;
  return `${header}<div class="shared-actions">
    ${listing ? '<button type="button" class="button" data-command="cancel">Cancel sale</button>' : ""}
    <button type="button" class="button" data-command="list">${listing ? "Edit price" : "Sell"}</button>
    <button type="button" class="button" data-command="transfer">Send</button>
  </div>`;
}

function bindItem(row: HTMLElement, item: SharedItem, status: SharedStatus, review: (action: SharedAction) => void, disable: () => void) {
  const { tokenId, listing } = item;
  row.querySelector<HTMLButtonElement>('[data-command="buy"]')?.addEventListener("click", () => {
    if (listing) review({ kind: "buy", tokenId, listingId: listing.listingId, price: listing.price });
  });
  row.querySelector<HTMLButtonElement>('[data-command="cancel"]')?.addEventListener("click", () => {
    if (listing) review({ kind: "cancel", tokenId, listingId: listing.listingId });
  });
  for (const kind of ["list", "transfer"] as const) {
    row.querySelector<HTMLButtonElement>(`[data-command="${kind}"]`)?.addEventListener("click", () => {
      const current = row.querySelector("form");
      current?.remove();
      if (current?.dataset.editor === kind) return;
      row.insertAdjacentHTML("beforeend", `<form data-editor="${kind}">
        ${kind === "list"
          ? `<label>Price (IPI)<input name="price" inputmode="decimal" placeholder="0.00" autocomplete="off" required></label>
             <label>Expiry block · current block ${esc(status.height)}
               <input name="expiry" inputmode="numeric" pattern="[0-9]+" autocomplete="off" required></label>`
          : '<label>Recipient address<input name="recipient" placeholder="ipi1…" autocomplete="off" spellcheck="false" required></label>'}
        <button class="button primary">Review ${kind === "list" ? "listing" : "transfer"}</button>
      </form>`);
      const form = row.querySelector("form")!;
      form.querySelector("input")!.focus();
      form.onsubmit = event => {
        event.preventDefault();
        event.stopPropagation();
        const data = new FormData(form);
        const listingId = listing?.listingId ?? null;
        review(kind === "list"
          ? { kind, tokenId, listingId, priceIpi: String(data.get("price")).trim(), expiresHeight: String(data.get("expiry")).trim() }
          : { kind, tokenId, listingId, recipient: String(data.get("recipient")).trim() });
      };
      disable();
    });
  }
}

function bindItemHistory(row: HTMLElement, api: SharedBridge, status: SharedStatus, tokenId: string) {
  const panel = document.createElement("details");
  panel.className = "item-history";
  panel.innerHTML = "<summary>Purchases and transfers</summary><div></div>";
  const content = panel.querySelector("div")!;
  row.append(panel);
  const load = async (page: number) => {
    content.textContent = "Checking indexed transactions…";
    try {
      const { entries, more } = await api.itemHistory(status.card, status.vault!, tokenId, page);
      if (!panel.isConnected) return;
      const label = (address: string) => address === status.vault ? "This wallet" : address === status.card ? "This card" : address;
      content.innerHTML = entries.map(event => `
        <div>
          <strong>${event.price ? "Purchased for " + formatIpi(event.price) : "Transferred"}</strong>
          · ${esc(new Date(event.timestamp).toLocaleString())} · Block ${esc(event.height)}
          <p>From <code>${esc(label(event.sender))}</code></p>
          <p>To <code>${esc(label(event.recipient))}</code></p>
          <p>Transaction <code>${esc(event.txHash)}</code></p>
        </div>`).join("") || "<p>No indexed purchases or transfers on this page.</p>";
      if (page > 1 || more) {
        content.insertAdjacentHTML("beforeend", `<div class="nft-pages">
          <button type="button" class="button" data-newer ${page > 1 ? "" : "disabled"}>Newer</button>
          <button type="button" class="button" data-older ${more ? "" : "disabled"}>Older</button>
        </div>`);
        content.querySelector("[data-newer]")!.addEventListener("click", () => void load(page - 1));
        content.querySelector("[data-older]")!.addEventListener("click", () => void load(page + 1));
      }
    } catch {
      content.textContent = "Transaction index unavailable. Reopen to try again.";
    }
  };
  panel.ontoggle = () => { if (panel.open) void load(1); };
}

export function bindSharedItems(
  root: HTMLElement, api: SharedBridge, status: SharedStatus, review: (action: SharedAction) => void, disable: () => void,
  initial: SharedInventory = "digital",
) {
  const available: SharedInventory[] = ["digital", "market", "personal"];
  if (status.physical) available.push("physical", "personalPhysical");
  root.innerHTML = `<div class="shared-tabs" role="group" aria-label="NFT inventory">
    ${available.map(kind => `<button type="button" class="button" data-kind="${kind}">${tabs[kind]}</button>`).join("")}
  </div><div class="inventory-filter" role="group" aria-label="Filter digital holdings">
    ${filters.map(f => `<button type="button" data-filter="${f}">${f}</button>`).join("")}
  </div><section class="form-panel" aria-live="polite"></section>`;
  const pane = root.querySelector("section")!;
  const bar = root.querySelector<HTMLElement>(".inventory-filter")!;
  const activeFilters: Record<"digital" | "personal", Filter> = { digital: "All", personal: "All" };
  let request = 0;
  let visible: SharedInventory = "digital";
  async function load(kind: SharedInventory, cursors: string[] = [], refresh = false) {
    const idle = () => document.visibilityState === "visible" && !pane.querySelector("[data-editor], input:checked, textarea, details[open], :focus") && !pane.closest("[inert]");
    const current = ++request;
    visible = kind;
    pane.toggleAttribute("data-paged", cursors.length > 0);
    const physical = kind === "physical" || kind === "personalPhysical";
    const fromCard = kind === "personal" || kind === "personalPhysical";
    bar.hidden = kind !== "digital" && kind !== "personal";
    const selected = kind === "digital" || kind === "personal" ? activeFilters[kind] : "All";
    for (const button of bar.querySelectorAll("button")) {
      // V2 has no mint operation. A personal minter can still hold its own items.
      button.hidden = button.dataset.filter === "Created" && kind !== "personal";
      button.setAttribute("aria-pressed", String(button.dataset.filter === selected));
    }
    for (const button of root.querySelectorAll("button[data-kind]")) {
      button.setAttribute("aria-pressed", String((button as HTMLButtonElement).dataset.kind === kind));
    }
    if (!refresh) pane.textContent = "Checking the collection…";
    try {
      const items: SharedItem[] = [];
      let next: string | null = cursors.at(-1) ?? null;
      // Skip a bounded number of empty pages. The cursor always points beyond
      // the last inspected token, including when a filter matched nothing.
      for (let scanned = 0; scanned < 3; scanned++) {
        const page = await api.page(status.card, status.vault!, kind, next ?? undefined);
        if (!pane.isConnected || request !== current || (refresh && !idle())) return;
        items.push(...page.items.filter(item => selected === "All" || (selected === "Listed" ? item.listing : origin(item) === selected)));
        next = page.next;
        if (selected === "All" || items.length || !next) break;
      }
      if (!pane.isConnected || request !== current || (refresh && !idle())) return;
      const title = kind === "market" ? "Available listings" : fromCard ? "Owned by this card" : "Owned by the wallet";
      pane.innerHTML = `<h2>${title}</h2>
        <details class="shared-identity" ${physical ? "open" : ""}><summary>Collection and wallet addresses</summary>
          <p>Collection <code>${esc(physical ? status.physical : status.digital)}</code></p>
          <p>Wallet <code>${esc(status.vault)}</code></p>
        </details>
        ${kind === "digital" || kind === "personal" ? "<p>Labels show the latest indexed acquisition. Missing or delayed history can leave the origin unknown.</p>" : ""}
        ${kind === "personal" && items.length ? `<p class="shared-warning">Select up to eight NFTs to move into the wallet. Every active card will have access. Moving a token cancels its listing and clears its individual approvals.</p>` : ""}
        ${items.length ? `<ul class="shared-rows shared-items">${items.map(item => `<li>${itemMarkup(item, kind, status)}</li>`).join("")}</ul>`
          : `<p>${next || cursors.length ? "No matching items on this page." : selected !== "All" ? "No items match this filter." : kind === "market" ? "No active listings." : fromCard ? "No items to move from this card." : "This wallet holds no items in the collection."}</p>`}
        ${kind === "personal" && items.length ? `<button type="button" class="button primary" data-command="migrate" disabled>Review move</button>` : ""}
        ${physical && items.length ? `<form data-physical>
          <h3>${fromCard ? "Move an item into this wallet" : "Send an item from this wallet"}</h3>
          <p>Scan the chip in NFT Pokédex and prepare a transfer to ${fromCard ? "the wallet address above" : "the recipient"}. Paste the exported transfer_nft message, then verify the item and recipient.</p>
          <label>Transfer message (JSON)<textarea name="message" rows="4" required autocomplete="off" spellcheck="false"></textarea></label>
          <button class="button primary">Review physical transfer</button></form>` : ""}
        ${next || cursors.length ? `<div class="nft-pages">
          <button class="button" data-prev ${cursors.length ? "" : "disabled"}>Previous</button>
          <span>Page ${cursors.length + 1}</span>
          <button class="button" data-next ${next ? "" : "disabled"}>Next</button>
        </div>` : ""}`;
      pane.querySelectorAll<HTMLElement>("li").forEach((row, i) => {
        bindItem(row, items[i], status, review, disable);
        if (!physical) bindItemHistory(row, api, status, items[i].tokenId);
      });
      pane.querySelector("[data-prev]")?.addEventListener("click", () => void load(kind, cursors.slice(0, -1)));
      pane.querySelector("[data-next]")?.addEventListener("click", () => next && void load(kind, [...cursors, next]));
      const migrate = pane.querySelector<HTMLButtonElement>('[data-command="migrate"]');
      if (migrate) {
        const selected = () => Array.from(pane.querySelectorAll<HTMLInputElement>("input:checked"), node => node.value);
        pane.querySelectorAll("input").forEach(input => input.addEventListener("change", () => {
          const count = selected().length;
          migrate.disabled = count < 1 || count > 8;
          migrate.textContent = count ? `Review move (${count})` : "Review move";
          disable();
        }));
        migrate.onclick = () => review({ kind: "migrate", tokenIds: selected() });
      }
      const transfer = pane.querySelector<HTMLFormElement>("form[data-physical]");
      if (transfer) transfer.onsubmit = event => {
        event.preventDefault();
        event.stopPropagation();
        review({ kind: "physical", message: transfer.querySelector("textarea")!.value.trim() });
      };
      disable();
    } catch {
      if (!pane.isConnected || request !== current || (refresh && !idle())) return;
      pane.textContent = "Could not verify these NFTs. Refresh or choose another collection.";
    }
  }
  for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-kind]")) {
    button.onclick = () => void load(button.dataset.kind as SharedInventory);
  }
  for (const button of bar.querySelectorAll("button")) {
    button.onclick = () => {
      if (visible !== "digital" && visible !== "personal") return;
      activeFilters[visible] = button.dataset.filter as Filter;
      void load(visible);
    };
  }
  root.addEventListener("shared-sync-items", () => {
    if (!pane.hasAttribute("data-paged") && pane.querySelector("h2")) void load(visible, [], true);
  });
  void load(available.includes(initial) ? initial : "digital");
}
