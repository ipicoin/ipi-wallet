import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";
import { ipiRequest } from "./payment-qr";
import { parseSharedLink, sharedLink } from "./shared-link";
import { mount, unmount, type ComponentProps } from "svelte";
import Shared from "./Shared.svelte";
import type { SharedAction, SharedBridge, SharedReceipt, SharedReview, SharedStatus } from "../electron/shared-types";
import { deriveCardCredential } from "./card-kdf";
import QRCode from "qrcode";
import "./shared.css";

export const sharedCopy = {
  overview: { title: "Your wallet", description: `Shared IPI and NFT holdings on ${IPI_NETWORK_NAME}.` },
  "send-card": { title: "Send", description: "Payments come from the shared balance. Your card pays the network fee." },
  "receive-card": { title: "Receive", description: "Every active card uses the same wallet address." },
  cards: { title: "Cards", description: "Each active card can spend all funds, move NFTs and change membership." },
  nfts: { title: "My NFTs", description: "The same collection is available with every active card." },
};
type Target = keyof typeof sharedCopy | "hardware";
type Imports = "personal" | "personalPhysical";

// Each render owns its DOM, account snapshot and review. A new card event removes
// the root synchronously, including any pending password field and receive QR.
export function bindShared(
  container: HTMLElement, api: SharedBridge, view: string, account: AccountStatus, go: (target: Target, source?: Imports) => void, lock: () => void,
  initial?: Imports,
) {
  const root = document.createElement("section");
  root.className = "shared-wallet";
  container.replaceChildren(root);
  let surface: ReturnType<typeof Shared> | undefined;
  const dispose = () => { if (surface) void unmount(surface); };
  if (!account.exists || !account.address) {
    surface = mount(Shared, { target: root, props: { view, api, requestReview: review, connected: account.cardConnected, mode: "empty" } });
    root.querySelector("button")!.onclick = () => go("hardware");
    return dispose;
  }
  const card = account.address;
  const connected = account.cardConnected;
  let unlocked = account.unlocked;
  let active: SharedStatus | undefined;
  let pending: SharedReview | undefined;
  let busy = false;
  let syncing = false;
  let signing = false;
  let generation = 0;
  let receipt: SharedReceipt | undefined;
  const showError = (reason: unknown) => {
    const alert = root.querySelector<HTMLElement>("[role=alert]")!;
    alert.textContent = reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "") : "Operation unavailable. Refresh the wallet to try again.";
    alert.scrollIntoView({ block: "nearest" });
  };
  function frame(mode: ComponentProps<typeof Shared>["mode"], status?: SharedStatus) {
    dispose();
    surface = mount(Shared, { target: root, props: {
      mode, status, view, connected, unlocked, receipt, api, initial, requestReview: review, review: pending,
    } });
  }
  function show(status: SharedStatus) {
    const vault = status.vault;
    frame("wallet", status);
    if (!vault || status.role !== "member") return;
    if (view === "cards") {
      const canvas = root.querySelector("[data-wallet-link] canvas") as HTMLCanvasElement;
      void QRCode.toCanvas(canvas, sharedLink(vault), { errorCorrectionLevel: "M", margin: 4, width: 256 }).catch(() => canvas.replaceWith("QR code unavailable"));
    } else if (view === "receive-card") {
      const canvas = root.querySelector("canvas")!;
      void QRCode.toCanvas(canvas, ipiRequest(vault), { errorCorrectionLevel: "M", margin: 4, width: 256 }).catch(() => canvas.replaceWith("QR code unavailable"));
    } else if (view === "nfts") {
      initial = undefined;
    }
  }

  async function load(vault?: string) {
    if (busy || signing) return;
    pending = active = undefined;
    const request = ++generation;
    frame("loading");
    try {
      const current = await api.status(card, vault);
      if (!root.isConnected || request !== generation) return;
      if (current.chainId !== IPI_CHAIN_ID) throw new Error(`The wallet must use ${IPI_NETWORK_NAME}.`);
      if (current.card !== card || (vault && current.vault !== vault)) throw new Error("Wallet changed. Refresh to check access.");
      active = current;
      show(current);
    } catch (reason) {
      if (!root.isConnected || request !== generation) return;
      frame("access");
      showError(reason);
    }
  }

  async function review(action: SharedAction) {
    if (!connected || !active || active.pendingHash || pending || busy || signing) return;
    const vault = action.kind === "create" ? null : active.vault;
    const request = ++generation;
    busy = true;
    const body = root.querySelector<HTMLElement>(".shared-body")!;
    body.inert = true;
    root.setAttribute("aria-busy","true");
    try {
      const next = await api.review(card, vault, action);
      if (!root.isConnected || request !== generation) return;
      if (next.card !== card || next.vault !== vault || next.chainId !== active.chainId || next.action !== action.kind) throw new Error("The review changed. Refresh and try again.");
      pending = next;
      frame("review");
      root.closest(".content")?.scrollTo(0, 0);
    } catch (reason) {
      if (root.isConnected && request === generation) showError(reason);
    } finally {
      root.removeAttribute("aria-busy");
      body.inert = false;
      busy = false;
    }
  }

  async function confirm(form: HTMLFormElement) {
    if (!pending || signing || busy || !form.isConnected) return;
    const review = pending;
    const request = generation;
    const current = () => root.isConnected && form.isConnected && request === generation && pending === review;
    signing = true;
    form.inert = true;
    root.setAttribute("aria-busy", "true");
    try {
      if (!(Date.parse(review.expiresAt) > Date.now())) throw new Error("Review expired. Refresh and review the operation again.");
      if (!unlocked) {
        const input = form.querySelector("input")!;
        const password = input.value;
        input.value = "";
        const credential = await deriveCardCredential(password, account.profile, account.credentialSalt);
        if (!current()) return;
        const authorized = await window.ipiDesktop.unlockCard(credential, account.credentialSalt);
        if (!current()) {
          if (authorized.unlocked) await window.ipiDesktop.lockCard();
          return;
        }
        if (!authorized.unlocked || authorized.address !== card || authorized.publicKey !== account.publicKey) throw new Error("Signing card changed.");
      }
      pending = undefined;
      unlocked = false;
      lock();
      receipt = await api.execute(review.reviewId);
      if (!root.isConnected || request !== generation) return;
      signing = false;
      await load();
    } catch (reason) {
      if (!root.isConnected || request !== generation) return;
      pending = undefined;
      unlocked = false;
      lock();
      void window.ipiDesktop.lockCard().catch(() => undefined);
      frame("refresh");
      showError(reason);
    } finally {
      signing = false;
      root.removeAttribute("aria-busy");
    }
  }

  async function acknowledge(form: HTMLFormElement) {
    if (busy || signing || !active?.pendingHash || !active.canAcknowledge || !form.querySelector("input:checked")) return;
    busy = true;
    form.inert = true;
    try {
      await api.acknowledge(card, active.pendingHash);
      busy = false;
      if (form.isConnected) await load();
    } catch (reason) {
      if (form.isConnected) showError(reason);
    } finally {
      form.inert = false;
      busy = false;
    }
  }

  root.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target as HTMLFormElement;
    const data = new FormData(form);
    const value = (name: string) => String(data.get(name) ?? "").trim();
    switch (form.dataset.action) {
      case "acknowledge": void acknowledge(form); break;
      case "confirm": void confirm(form); break;
      case "attach":
        try { void load(parseSharedLink(value("address"))); }
        catch (reason) { showError(reason); }
        break;
      case "create": case "deposit": void review({ kind: form.dataset.action, amount: value("amount") }); break;
      case "invite": void review({ kind: "invite", address: value("address") }); break;
      case "send": void review({ kind: "send", recipient: value("recipient"), amount: value("amount") }); break;
    }
  });
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest("button");
    if (!button || button.disabled || !root.contains(button)) return;
    const { copy, go: target, command, address } = button.dataset;
    if (button.dataset.openWallet) void load(button.dataset.openWallet);
    if (button.hasAttribute("data-load-qr")) button.form?.querySelector<HTMLInputElement>("input[type=file]")?.click();
    if (button.dataset.fund) {
      const input = button.form!.querySelector<HTMLInputElement>("[name=amount]")!;
      input.value = button.dataset.fund;
      input.focus();
    }
    if (copy) {
      button.disabled = true;
      const label = button.querySelector("span")!;
      void api.copy(card, copy).then(() => label.textContent = "Copied", () => label.textContent = "Copy failed")
        .finally(() => window.setTimeout(() => { button.disabled = false; label.textContent = "Copy"; }, 1500));
    }
    if (target === "nfts") {
      const source = button.dataset.source;
      go(target, source === "personal" || source === "personalPhysical" ? source : undefined);
    } else if (target === "cards" || target === "send-card" || target === "receive-card") go(target);
    if (command === "refresh" || command === "back") void load();
    if (command === "accept") void review({ kind: "accept" });
    if ((command === "remove" || command === "cancelInvite") && address) void review({ kind: command, address });
  });
  root.addEventListener("shared-lock", () => {
    unlocked = false;
    if (!pending) return;
    ++generation;
    pending = undefined;
    frame("locked");
  });
  root.addEventListener("shared-refresh", () => void load());
  // Quiet updates for another card's activity. Foreground navigation, paging,
  // signing and edits win even if they started while a response was in flight.
  async function sync() {
    const snapshot = active;
    const idle = () => root.isConnected && document.visibilityState === "visible" && snapshot === active &&
      !signing && !busy && !pending && !root.querySelector("details[open], [data-paged], [data-editor], input:checked, [aria-checked=true], textarea, input:focus, [role=alert]:not(:empty), [data-action=deposit] input:not(:placeholder-shown)");
    if (!idle() || syncing || !snapshot || !snapshot.vault || snapshot.role !== "member" || snapshot.pendingHash ||
        (view !== "overview" && view !== "nfts")) return;
    syncing = true;
    try {
      const state = await api.status(card);
      if (!idle() || state.card !== card) return;
      if (state.chainId !== IPI_CHAIN_ID) {
        active = undefined;
        frame("refresh");
        showError(new Error(`The wallet must use ${IPI_NETWORK_NAME}.`));
        return;
      }
      if (state.vault !== snapshot.vault || state.role !== "member" || state.pendingHash || state.notice) {
        active = state;
        show(state);
        return;
      }
      if (view === "overview") {
        await surface?.refresh(state, idle);
      } else {
        root.querySelector("[data-nft-root]")!.dispatchEvent(new Event("shared-sync-items"));
      }
      if (idle()) Object.assign(snapshot, state);
    } catch {
      if (idle()) showError(new Error("Could not update the wallet. Refresh to check the latest balance and ownership."));
    } finally { syncing = false; }
  }
  root.addEventListener("shared-sync", () => void sync());
  void load();
  return dispose;
}
