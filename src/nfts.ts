import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";
import "./nfts.css";
import { escapeHtml } from "./format";
import { icon } from "./icons";

export function bindNfts(root: HTMLElement, owner: string | null): void {
  if (!owner) {
    root.innerHTML = '<div class="empty-state"><strong>No IPI account</strong><p>Connect an initialized IPI Card to see your NFTs.</p></div>';
    return;
  }
  root.innerHTML = `
    <div class="nft-header">
      <div class="nft-heading"><h3>IPI Digital</h3><span class="tag">IPID</span>
        <button type="button" class="button" data-refresh>${icon("refresh")}Refresh</button></div>
      <dl></dl>
    </div>
    <div class="nft-results" aria-live="polite"></div>`;
  const refresh = root.querySelector<HTMLButtonElement>("[data-refresh]")!;
  const results = root.querySelector<HTMLElement>(".nft-results")!;
  const details = root.querySelector("dl")!;
  const cursors: string[] = [];
  const address = owner;

  async function load() {
    refresh.disabled = true;
    details.innerHTML = `<dt>Owner</dt><dd><code>${escapeHtml(address)}</code></dd>`;
    results.textContent = "Checking the collection and ownership…";
    try {
      const page = await window.ipiDesktop.assets.nfts(address, cursors.at(-1));
      // Card changes and navigation replace the entire view, including this root.
      if (!root.isConnected) return;
      if (!page) {
        results.textContent = "NFT viewing is off. Configure the IPI Digital collection and restart Wallet.";
        return;
      }
      if (page.owner !== address || page.chainId !== IPI_CHAIN_ID) throw new Error("Account or network changed");
      details.insertAdjacentHTML("beforeend", `
        <dt>Collection</dt><dd><code>${escapeHtml(page.collection)}</code></dd>
        <dt>Network</dt><dd>${IPI_NETWORK_NAME} · <code>${escapeHtml(page.chainId)}</code></dd>`);
      const empty = cursors.length ? "No more NFTs on this page." : "This address has no NFTs in IPI Digital yet.";
      results.innerHTML = page.tokens.length ? `
        <ul class="nft-list">${page.tokens.map(id => `
          <li>${icon("nfts")}<div><span>Token ID</span><code>${escapeHtml(id)}</code></div></li>`).join("")}</ul>`
        : `<div class="empty-state"><strong>${empty}</strong><p>After a purchase or transfer, refresh to check ownership again.</p></div>`;
      const next = page.next;
      if (next || cursors.length) {
        results.insertAdjacentHTML("beforeend", `
          <div class="nft-pages">
            <button type="button" class="button" data-previous ${cursors.length ? "" : "disabled"}>Previous</button>
            <span>Page ${cursors.length + 1}</span>
            <button type="button" class="button" data-next ${next ? "" : "disabled"}>Next</button>
          </div>`);
        results.querySelector<HTMLButtonElement>("[data-previous]")!.onclick = () => {
          cursors.pop();
          void load();
        };
        results.querySelector<HTMLButtonElement>("[data-next]")!.onclick = () => {
          if (!next) return;
          cursors.push(next);
          void load();
        };
      }
    } catch {
      if (root.isConnected) results.innerHTML = '<p role="alert">Could not verify the collection or ownership. Check your connection and collection settings, then refresh.</p>';
    } finally {
      if (root.isConnected) refresh.disabled = false;
    }
  }

  refresh.onclick = () => {
    cursors.length = 0;
    void load();
  };
  void load();
}
