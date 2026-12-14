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
  <p>Up to 20 outgoing IPI transfers from this card. Cleared when you switch cards or quit.</p>
  <div class="transfer-list"></div>
  <details id="incoming-payments"><summary>Incoming payments · IPI Testnet</summary>
    <div data-incoming class="transfer-list" aria-live="polite"></div>
  </details>
</section>`;

let requestId = 0;
export async function showTransfers(sender: string, refreshBalance: () => void, latest?: CardTransfer): Promise<void> {
  const list = document.querySelector<HTMLElement>("#transfer-history .transfer-list");
  if (!list) return;
  const id = ++requestId;
  let entries: CardTransfer[];
  try {
    entries = await window.ipiDesktop.listCardTransfers();
  } catch {
    if (!list.isConnected || id !== requestId) return;
    if (!latest) {
      list.textContent = "Could not load transfers. Reopen this view to try again.";
      return;
    }
    entries = [latest];
  }
  if (!list.isConnected || id !== requestId) return;
  const transfers = entries.filter(entry => entry.sender === sender);
  if (!transfers.length) {
    list.textContent = "No transfers this session.";
    return;
  }
  list.innerHTML = transfers.map((entry, index) => transferRow(entry,
    latest ? latest.txHash === entry.txHash : index === 0 && entry.state === "pending")).join("");
  list.querySelectorAll("details").forEach((row, index) => {
    const transfer = transfers[index];
    bindTransfer(row, transfer, refreshBalance);
    if (transfer.txHash === latest?.txHash) row.querySelector("summary")!.focus();
  });
}
