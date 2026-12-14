import { escapeHtml, formatIpi } from "./format";

const labels = {
  pending: "Unconfirmed",
  confirmed: "Confirmed",
  failed: "Failed on-chain",
  rejected: "Rejected",
};
const timestamp = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

export function transferRow(transfer: CardTransfer, open: boolean): string {
  const { txHash, recipient, amount, fee, createdAt, state, height, code } = transfer;
  const time = new Date(createdAt);
  const pending = state === "pending";
  const status = pending
    ? "The network may have received this transfer. Check its status before sending again."
    : state === "rejected"
      ? `Rejected before inclusion · Code ${code}`
      : `Block ${height}${state === "failed" ? ` · Code ${code}` : ""}`;
  return `<details class="transfer-row" ${open ? "open" : ""}>
    <summary>
      <span class="transfer-target">To ${escapeHtml(recipient.slice(0, 8))}…${escapeHtml(recipient.slice(-6))}</span>
      <strong>${escapeHtml(formatIpi(amount))}</strong>
      <time datetime="${time.toISOString()}">${escapeHtml(timestamp.format(time))}</time>
      <span class="transfer-state ${escapeHtml(state)}">${labels[state]}</span>
    </summary>
    <div class="transfer-detail">
      <p class="transfer-result">${escapeHtml(status)}</p>
      <dl>
        <dt>Recipient</dt><dd><code>${escapeHtml(recipient)}</code></dd>
        <dt>Reviewed fee</dt><dd>${escapeHtml(formatIpi(fee))}</dd>
        <dt>Transaction hash</dt><dd><code>${escapeHtml(txHash)}</code></dd>
      </dl>
      <div class="transfer-buttons">
        ${pending ? '<button type="button" class="button secondary" data-check>Check status</button>' : ""}
        <button type="button" class="button secondary" data-copy>Copy hash</button>
      </div>
      <div class="transfer-feedback" role="status"></div>
    </div>
  </details>`;
}

function bindTransfer(row: HTMLDetailsElement, transfer: CardTransfer, refreshBalance: () => void): void {
  const feedback = row.querySelector<HTMLElement>(".transfer-feedback")!;
  const copy = row.querySelector<HTMLButtonElement>("[data-copy]")!;
  copy.addEventListener("click", async () => {
    try {
      await window.ipiDesktop.copyTransactionHash(transfer.txHash);
      feedback.textContent = "Hash copied.";
    } catch {
      feedback.textContent = "Select the transaction hash to copy it manually.";
    }
  });
  const check = row.querySelector<HTMLButtonElement>("[data-check]");
  check?.addEventListener("click", async () => {
    const hadFocus = document.activeElement === check;
    check.disabled = true;
    check.textContent = "Checking…";
    feedback.textContent = "";
    try {
      const updated = await window.ipiDesktop.recheckCardTransfer(transfer.txHash);
      if (!row.isConnected) return;
      if (updated.state === "pending") {
        feedback.textContent = "Still unconfirmed. Try checking again later.";
      } else {
        row.insertAdjacentHTML("afterend", transferRow(updated, row.open));
        const replacement = row.nextElementSibling as HTMLDetailsElement;
        bindTransfer(replacement, updated, refreshBalance);
        row.remove();
        if (hadFocus && document.activeElement === document.body) replacement.querySelector("summary")!.focus({ preventScroll: true });
        refreshBalance();
      }
    } catch {
      feedback.textContent = "Could not check the transfer. Try again later.";
    } finally {
      check.disabled = false;
      check.textContent = "Check status";
    }
  });
}

export const historySection = `<section class="transfer-history" id="transfer-history" aria-labelledby="history-heading">
  <h2 id="history-heading">Recent transfers</h2>
  <p>Outgoing IPI transfers from this card · IPI Testnet</p>
  <div data-recovery></div>
  <nav class="inline-actions" data-pages aria-label="Outgoing transfers" hidden>
    <button class="button secondary" type="button" data-newer>Newer</button>
    <span role="status"></span>
    <button class="button secondary" type="button" data-older>Older</button>
  </nav>
  <div class="transfer-list" data-outgoing></div>
  <details id="incoming-payments"><summary>Incoming payments · IPI Testnet</summary>
    <div data-incoming class="transfer-list" aria-live="polite"></div>
  </details>
</section>`;

let requestId = 0;
export async function showTransfers(sender: string, refreshBalance: () => void, latest?: CardTransfer): Promise<void> {
  const section = document.querySelector<HTMLElement>("#transfer-history");
  if (!section) return;
  const list = section.querySelector<HTMLElement>("[data-outgoing]")!;
  const nav = section.querySelector<HTMLElement>("[data-pages]")!;
  const newer = nav.querySelector<HTMLButtonElement>("[data-newer]")!;
  const older = nav.querySelector<HTMLButtonElement>("[data-older]")!;
  const id = ++requestId;
  const active = () => section.isConnected && id === requestId;
  let page = 0;
  let revision = 0;
  async function load(target: number, focus?: CardTransfer): Promise<void> {
    const current = ++revision;
    page = target;
    newer.disabled = older.disabled = true;
    nav.querySelector("span")!.textContent = `Page ${target + 1}`;
    list.textContent = "Loading transfers…";
    let entries: CardTransfer[];
    try {
      entries = await window.ipiDesktop.listCardTransfers(target);
    } catch {
      if (!active() || current !== revision) return;
      if (!focus) {
        list.innerHTML = 'Could not load transfers. <button class="text-button" type="button">Try again</button>';
        list.querySelector("button")!.onclick = () => void load(target);
        newer.disabled = target === 0;
        return;
      }
      entries = [focus];
    }
    if (!active() || current !== revision) return;
    const transfers = entries.filter(entry => entry.sender === sender);
    list.innerHTML = transfers.map((entry, index) => transferRow(entry,
      focus ? focus.txHash === entry.txHash : index === 0 && entry.state === "pending")).join("") || "No outgoing transfers available.";
    list.querySelectorAll("details").forEach((row, index) => {
      const transfer = transfers[index];
      bindTransfer(row, transfer, refreshBalance);
      if (transfer.txHash === focus?.txHash) row.querySelector("summary")!.focus();
    });
    // A full page may be the last one. Only probe local history, never the network.
    const more = transfers.length === 20 && await window.ipiDesktop.listCardTransfers(target + 1)
      .then(rows => rows.some(row => row.sender === sender), () => true);
    if (!active() || current !== revision) return;
    nav.hidden = !target && !more;
    newer.disabled = target === 0;
    older.disabled = !more;
  }
  newer.onclick = () => void load(page - 1);
  older.onclick = () => void load(page + 1);
  await load(0, latest);
}
