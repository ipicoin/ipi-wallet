import { IPI_NETWORK_NAME } from "../electron/ipi-network";
import type { RecoveryMode } from "../electron/transfer-types";

const labels = {
  off: "Payment recovery is off",
  on: "Payment recovery is on · 30 days",
  blocked: "Payment recovery unavailable",
};

export async function bindRecovery(owner: string, connected: boolean): Promise<void> {
  const panel = document.querySelector<HTMLElement>("[data-recovery]");
  if (!panel) return;
  const bridge = window.ipiDesktop.payments;
  let mode: RecoveryMode;
  try { mode = await bridge.recovery(owner); } catch {
    panel.textContent = "Could not read payment recovery settings.";
    return;
  }
  if (!panel.isConnected) return;
  panel.innerHTML = `<details>
    <summary></summary>
    <div class="transfer-detail">
      <p data-warning></p>
      <p>Keep this account’s pending ${IPI_NETWORK_NAME} transfers encrypted on this computer.
      Wallet deletes each saved copy on resolution or 30 days after the attempt, whichever comes first.
      If closed, Wallet cleans up at next start.</p>
      <p>After restarting, connect the same card to check status without signing again.</p>
      <div class="inline-actions"><button type="button" class="button secondary"></button>
        <button type="button" class="text-button" hidden>Cancel</button></div>
      <p role="status"></p>
    </div>
  </details>`;
  const details = panel.querySelector("details")!;
  const button = panel.querySelector("button")!;
  const cancel = panel.querySelector<HTMLButtonElement>(".text-button")!;
  const status = panel.querySelector<HTMLElement>("[role=status]")!;
  const warning = panel.querySelector<HTMLElement>("[data-warning]")!;
  function render(): void {
    details.querySelector("summary")!.textContent = labels[mode];
    details.classList.toggle("blocked", mode === "blocked");
    if (mode === "blocked") details.open = true;
    warning.textContent = mode === "blocked"
      ? "New IPI payments are blocked. Check the desktop keyring and restart Wallet before considering deletion."
      : mode === "off" ? "Copy your hashes before closing Wallet. Pending payments are only in memory." : "";
    button.textContent = mode === "off" ? "Enable encrypted recovery" : "Turn off and delete…";
    button.disabled = !connected;
    cancel.hidden = true;
    status.textContent = connected ? "" : "Reconnect the same card to change this setting.";
  }
  cancel.onclick = () => { render(); button.focus(); };
  button.onclick = async () => {
    if (mode !== "off" && cancel.hidden) {
      status.textContent = "Delete saved transfers for this account? This cannot undo a payment. Save any hashes first.";
      button.textContent = "Delete saved data";
      cancel.hidden = false;
      return;
    }
    const enable = mode === "off";
    button.disabled = cancel.disabled = true;
    try {
      mode = await bridge.setRecovery(owner, enable);
      render();
      status.textContent = enable ? "Encrypted recovery enabled." : "Saved data deleted. Current receipts remain in memory until you switch cards or quit.";
    } catch {
      try { mode = await bridge.recovery(owner); } catch { /* Keep last known mode. */ }
      render();
      status.textContent = "Could not change recovery. Check the card and desktop keyring, then try again.";
    } finally { cancel.disabled = false; }
  };
  render();
}
