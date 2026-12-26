import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";
import { ipiRequest, readQrImage } from "./payment-qr";
import { parseSharedLink, sharedLink } from "./shared-link";
import { actionGas, createGas, sharedFee } from "../electron/shared-fees";
import { bindIpiRequest, requestView } from "./payments";
import type { SharedAction, SharedBridge, SharedEntry, SharedReceipt, SharedReview, SharedStatus } from "../electron/shared-types";
import { deriveCardCredential } from "./card-kdf";
import { escapeHtml as esc, formatIpi } from "./format";
import { cardTraces, icon } from "./icons";
import { bindIncoming } from "./recipients";
import { bindSharedItems, detectImports } from "./shared-items";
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
const labels: Record<SharedAction["kind"],string> = {
  create: "Create wallet", accept: "Accept invitation", invite: "Invite card", cancelInvite: "Cancel invitation", remove: "Remove card",
  deposit: "Add funds", send: "Send IPI", buy: "Buy NFT", list: "List NFT", cancel: "Cancel sale", transfer: "Send NFT",
  migrate: "Move NFTs into wallet", physical: "Transfer physical NFT",
};

function addressLine(title: string, value: string) {
  return `<div class="shared-address"><span>${title}</span><code>${esc(value)}</code>
    <button class="text-button" type="button" data-copy="${esc(value)}">${icon("copy")} <span>Copy</span></button></div>`;
}
const attach = `<form data-action="attach">
  <label>Wallet address or link<input name="address" placeholder="ipi1… or ipi-vault:…" required spellcheck="false" autocomplete="off"></label>
  <div class="shared-actions"><button class="button">Check access</button>
    <button class="text-button" type="button" data-load-qr>Read QR image</button>
    <input type="file" hidden accept="image/png,image/jpeg,image/webp" aria-label="Wallet QR image">
  </div></form>`;
const suggestions = '<div data-discovery role="status">Looking for wallets linked to this card…</div>';
const amount = (label: string, initial = "") => `<label>${label} (IPI)
  <input name="amount" value="${initial}" inputmode="decimal" placeholder="0.00" autocomplete="off" required></label>`;

function cardInfo(status: SharedStatus) {
  return `<section class="form-panel">
    <h2>This card</h2>
    ${addressLine("Card address", status.card)}
    <p>Card balance <strong data-card-balance>${formatIpi(status.cardBalance)}</strong>. Keep enough here for network fees.</p>
    ${status.role === "member" ? `<details><summary>Add funds from this card</summary>
      <form data-action="deposit">${amount("Amount to add")}<button class="button">Review deposit</button></form>
    </details>` : ""}
  </section>`;
}
function onboarding(status: SharedStatus) {
  const invited = status.role === "invited" && status.vault;
  const fee = sharedFee(createGas);
  const reserve = sharedFee(actionGas) * 10n;
  const deposit = BigInt(status.cardBalance) - fee - reserve;
  return `${invited || status.pendingHash ? "" : suggestions}
    <div class="shared-setup"><section class="form-panel">
    ${invited ? `<h2>Join this wallet</h2><p>Wallet <code>${esc(status.vault)}</code></p>
      <p>Check this address with the person who invited you. Anyone can send an invitation.</p>
      <p>All active cards have equal control over the funds, NFTs and membership. Your existing card assets stay on your address until you move them.</p>
      <p>Keep at least <strong>0.0015 IPI</strong> on this card for the acceptance fee. A current member can send it from the shared balance to your card address below.</p>
      <button class="button primary" data-command="accept">Review invitation</button>` :
    `<h2>Set up your wallet</h2>
      <p>Create one address for your IPI and NFT purchases. Cards you add later share the same holdings.</p>
      <p>Creation fee <strong>${formatIpi(String(fee))}</strong> · Available on this card <strong>${formatIpi(status.cardBalance)}</strong></p>
      <form data-action="create">${amount("Initial deposit from this card", "0")}
        ${deposit > 0n ? `<button class="text-button" type="button" data-fund="${formatIpi(String(deposit)).split(" ")[0]}">Use balance and keep ${formatIpi(String(reserve))} for 10 standard actions</button>` : ""}
        ${BigInt(status.cardBalance) < fee ? '<p class="shared-warning">Fund the card address below to cover the creation fee.</p>' : ""}
        <button class="button primary" ${BigInt(status.cardBalance) < fee ? "disabled" : ""}>Review wallet creation</button>
      </form>`}
    </section>
    <section class="form-panel"><h2>Already have a wallet?</h2>
      <p>Open it on this device or check an invitation. Find the wallet QR under Cards on a linked device.</p>${attach}
      <p>Check the address before continuing. Opening a wallet does not grant access or move funds.</p>
    </section></div>${cardInfo(status)}`;
}

async function findWallets(container: HTMLElement, api: SharedBridge, status: SharedStatus) {
  try {
    const wallets = (await api.discover(status.card)).filter(entry => entry.vault !== status.vault);
    if (!container.isConnected) return;
    container.innerHTML = wallets.length ? `
      <h2>Wallets for this card</h2>
      <ul class="shared-rows">${wallets.map(w => `<li><div>
        <strong>${w.role === "member" ? "Active membership" : "Invitation"}</strong> · ${w.members} active ${w.members === 1 ? "card" : "cards"}
        <br><code>${esc(w.vault)}</code></div>
        <button type="button" class="button" data-open-wallet="${esc(w.vault)}">${w.role === "member" ? "Open wallet" : "Check invitation"}</button>
      </li>`).join("")}</ul>
      <p>Only recent activity is shown. Verify the address before opening a wallet.</p>`
      : "No other wallets found in recent activity. You can also enter an address or use a QR image.";
  } catch {
    container.textContent = "Recent wallets unavailable. Use a wallet address or QR image to check access.";
  }
}

function overview(status: SharedStatus, incoming: boolean) {
  const count = status.members.length;
  const balance = formatIpi(status.balance);
  return `<section class="portfolio-card personal">
    ${cardTraces("ipi")}
    <div class="portfolio-top">
      <small>Shared balance</small>
      <div class="portfolio-value${balance.length > 14 ? " precise" : ""}">${balance}</div>
      <button type="button" class="text-button shared-members" data-go="cards">${icon("cards")} <span>${count} active card${count === 1 ? "" : "s"}</span> ${icon("arrow")}</button>
      <div class="portfolio-actions">
        <button class="button primary" data-go="receive-card">${icon("receive-card")} Receive</button>
        <button class="button" data-go="send-card">${icon("send-card")} Send</button>
        <button class="button" data-go="nfts">${icon("nfts")} My NFTs</button>
      </div>
    </div>
    <div class="portfolio-account">${addressLine("Wallet", status.vault!)}</div>
  </section>
  <div data-imports></div>
  <section class="form-panel"><h2>Wallet activity</h2>
    <p>Successful wallet actions only. Direct deposits and proceeds from sales change the balance without adding an entry here.</p>
    <div data-history role="status">Loading activity…</div>
    ${incoming ? `<details id="incoming-payments"><summary>Incoming IPI</summary>
      <p>Indexed transfers to this wallet, including proceeds from sales. The index may lag behind the balance.</p>
      <div data-incoming role="status"></div>
    </details>` : ""}
  </section>
  ${cardInfo(status)}`;
}

function cardList(status: SharedStatus) {
  function row(address: string, invitation: boolean) {
    return `<li><div><code>${esc(address)}</code> ${address === status.card ? '<span class="tag green">This card</span>' : ""}</div>
      <button type="button" class="text-button danger" data-command="${invitation ? "cancelInvite" : "remove"}" data-address="${esc(address)}"
        ${!invitation && status.members.length === 1 ? "disabled" : ""}>${invitation ? "Cancel invitation" : "Remove"}</button></li>`;
  }
  return `<section class="form-panel">
    ${addressLine("Wallet", status.vault!)}
    <details data-wallet-link><summary>Open on another device</summary>
      <p>Use this link in Wallet with an active or invited card. It contains only the public address, network and Vault version.</p>
      <div class="qr-frame"><canvas role="img" aria-label="Open wallet QR code"></canvas></div>
      <code>${esc(sharedLink(status.vault!))}</code>
    </details>
    <h2>Active cards</h2><ul class="shared-rows">${status.members.map(a => row(a, false)).join("")}</ul>
    ${status.members.length === 1 ? "<p>At least one card must remain active.</p>" : ""}
    ${status.invitations.length ? `<h2>Pending invitations</h2><ul class="shared-rows">${status.invitations.map(a => row(a, true)).join("")}</ul>` : ""}
    <hr><h3>Invite another card</h3>
    <p>Use the address shown under “This card” on the other device. The new card needs at least 0.0015 IPI to accept. You can send it from this wallet.</p>
    <form data-action="invite"><label>New card address<input name="address" placeholder="ipi1…" autocomplete="off" spellcheck="false" required></label>
    <button class="button primary">Review invitation</button></form>
    ${status.pendingHash ? "" : `<details data-switch><summary>Open a different wallet</summary>${suggestions}${attach}</details>`}
  </section>${cardInfo(status)}`;
}

const historyLabels: Record<string, string> = {
  instantiate: "Wallet created", invite_card: "Card invited", accept_invitation: "Invitation accepted",
  cancel_invitation: "Invitation canceled", remove_card: "Card removed", transfer: "IPI sent",
  buy: "NFT purchased", list: "NFT listed", cancel: "Listing canceled", transfer_nft: "NFT sent", transfer_physical: "Physical NFT sent",
};
function entry(row: SharedEntry) {
  return `<li>
    <div><strong>${esc(Object.hasOwn(historyLabels, row.action) ? historyLabels[row.action] : row.action.replaceAll("_", " "))}</strong> ${row.tokenId ? `<code>${esc(row.tokenId)}</code>` : ""}
      <details><summary>Block ${esc(row.height)}</summary>
        <div>Controller <code>${esc(row.controller)}</code></div>
        ${row.address ? `<div>Address <code>${esc(row.address)}</code></div>` : ""}
        <div>Record <code>${esc(row.id)}</code></div>
      </details>
    </div>
    ${row.amount !== null ? `<strong>${formatIpi(row.amount)}</strong>` : ""}
  </li>`;
}
async function history(root: HTMLElement, bridge: SharedBridge, status: SharedStatus, cursors: string[] = [], refresh?: () => boolean) {
  const pane = root.querySelector<HTMLElement>("[data-history]")!;
  if (!refresh) {
    pane.toggleAttribute("data-paged", cursors.length > 0);
    pane.textContent = "Loading activity…";
  }
  try {
    const { entries, next } = await bridge.history(status.card, status.vault!, cursors.at(-1));
    if (!pane.isConnected || (refresh && !refresh())) return;
    pane.innerHTML = entries.length ? `<ul class="shared-rows">${entries.map(entry).join("")}</ul>` : "No wallet activity on this page.";
    if (cursors.length || next) {
      pane.insertAdjacentHTML("beforeend", `<div class="nft-pages">
        <button class="button" data-prev ${cursors.length ? "" : "disabled"}>Newer</button>
        <button class="button" data-next ${next ? "" : "disabled"}>Older</button>
      </div>`);
      pane.querySelector("button[data-prev]")!.addEventListener("click", () => void history(root, bridge, status, cursors.slice(0, -1)));
      pane.querySelector("button[data-next]")!.addEventListener("click", () => next && void history(root, bridge, status, [...cursors, next]));
    }
  } catch {
    if (!refresh || refresh()) pane.textContent = "Wallet activity unavailable. Refresh to try again.";
  }
}

function reviewForm(review: SharedReview, unlocked: boolean) {
  const summary = [
    { label: "Network", value: `${IPI_NETWORK_NAME} · ${review.chainId}` },
    { label: "Signing card", value: review.card },
    { label: "Wallet", value: review.vault ?? "New wallet" },
    ...review.details,
    { label: "Network fee", value: formatIpi(review.fee) + " from this card" },
    { label: "Review expires", value: new Date(review.expiresAt).toLocaleString() },
  ];
  return `<form class="form-panel" data-action="confirm">
    <h2>Review · ${labels[review.action]}</h2>
    <div class="review">${summary.map(({label, value}) => `<span>${esc(label)}</span><strong>${esc(value)}</strong>`).join("")}</div>
    ${review.warnings.map(value => `<p class="shared-warning">${esc(value)}</p>`).join("")}
    ${unlocked ? "" : `<label>Card Password<input type="password" minlength="10" maxlength="128" required autocomplete="current-password"></label>`}
    <div class="shared-actions"><button type="button" class="button" data-command="back">Cancel</button>
    <button class="button primary">${unlocked ? "Sign and submit" : "Unlock, sign and submit"}</button></div>
  </form>`;
}

function pendingNotice(status: SharedStatus) {
  if (!status.pendingHash) return "";
  return `<div class="shared-warning">
    <p role="status">${status.canAcknowledge ? "No indexed receipt after expiry." : "Waiting for the receipt."}
      Transaction <code>${esc(status.pendingHash)}</code></p>
    <button data-command="refresh" class="button">Check status</button>
    ${status.canAcknowledge ? `<details>
      <summary>Review an expired transaction</summary>
      <p>Only continue after checking the original transaction and balances. This does not cancel it.</p>
      <form data-action="acknowledge">
        <label><input type="checkbox" required> I checked the transaction and balances.</label>
        <button type="submit" class="button">Acknowledge and clear pending status</button>
      </form>
    </details>` : ""}
  </div>`;
}

// Each render owns its DOM, account snapshot and review. A new card event removes
// the root synchronously, including any pending password field and receive QR.
export function bindShared(
  container: HTMLElement, api: SharedBridge, view: string, account: AccountStatus, go: (target: Target, source?: Imports) => void, lock: () => void,
  initial?: Imports,
) {
  const root = document.createElement("section");
  root.className = "shared-wallet";
  container.replaceChildren(root);
  if (!account.exists || !account.address) {
    root.innerHTML = `<div class="empty-state"><h2>${account.cardConnected ? "Set up your IPI Card" : "Connect an IPI Card"}</h2>
      <p>Insert an initialized card to open a shared wallet.</p>
      <button class="button primary" data-open-card>Open IPI Card</button></div>`;
    root.querySelector("button")!.onclick = () => go("hardware");
    return;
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
  function disabled() {
    for (const button of root.querySelectorAll<HTMLButtonElement>("form:not([data-action=attach], [data-action=acknowledge]) button:not([type=button]), [data-command]:not([data-command=refresh])")) {
      if (!connected || active?.pendingHash) button.disabled = true;
    }
  }
  function frame(html: string) {
    root.innerHTML = `<div role="alert"></div><div class="shared-body">${html}</div>`;
    disabled();
  }
  function show(status: SharedStatus) {
    const vault = status.vault;
    const common = `
      ${receipt ? `<div role="status" class="shared-confirmed">Confirmed in block ${esc(receipt.height)} <code>${esc(receipt.txHash)}</code></div>` : ""}
      ${pendingNotice(status)}
      ${status.notice ? `<div class="shared-warning">${esc(status.notice)}</div>` : ""}
      ${connected ? "" : '<p class="shared-warning">View only. Insert the same card to sign.</p>'}`;
    if (!vault || status.role !== "member") {
      frame(common + onboarding(status));
      const recent = root.querySelector<HTMLElement>("[data-discovery]");
      if (recent) void findWallets(recent, api, status);
    } else if (view === "cards") {
      frame(common + cardList(status));
      const canvas = root.querySelector("[data-wallet-link] canvas") as HTMLCanvasElement;
      void QRCode.toCanvas(canvas, sharedLink(vault), { errorCorrectionLevel: "M", margin: 4, width: 256 }).catch(() => canvas.replaceWith("QR code unavailable"));
      root.querySelector("[data-switch]")?.addEventListener("toggle", () => {
        const recent = root.querySelector<HTMLElement>("[data-switch][open] [data-discovery]");
        if (recent) void findWallets(recent, api, status);
      });
    } else if (view === "send-card") {
      frame(common + `<section class="form-panel">
        ${addressLine("From wallet", vault)}
        <p>Available <strong>${formatIpi(status.balance)}</strong> · Card balance for fees <strong>${formatIpi(status.cardBalance)}</strong></p>
        <form data-action="send"><label>Recipient address<input name="recipient" placeholder="ipi1…" required autocomplete="off" spellcheck="false"></label>
          ${amount("Amount")}<button class="button primary">Review payment</button></form>
      </section>
      <details data-pay-qr><summary>Pay by QR</summary>${requestView}</details>`);
      bindIpiRequest(root, (_, recipient, requested) => {
        const input = root.querySelector<HTMLInputElement>("[data-action=send] input[name=recipient]")!;
        input.value = recipient;
        const amountField = root.querySelector<HTMLInputElement>("[data-action=send] input[name=amount]")!;
        amountField.value = requested ?? "";
        root.querySelector<HTMLDetailsElement>("[data-pay-qr]")!.open = false;
        root.querySelector<HTMLFormElement>("#read-qr")!.reset();
        (requested ? input : amountField).focus();
      });
    } else if (view === "receive-card") {
      frame(common + `<section class="receive-card"><strong>${IPI_NETWORK_NAME}</strong>
        <div class="qr-frame"><canvas role="img" aria-label="Shared wallet payment QR code"></canvas></div>
        ${addressLine("Wallet", vault)}
        <p>Use this address for IPI and the supported NFT collections on ${IPI_NETWORK_NAME} only.</p>
        <p>IPI Digital <code>${esc(status.digital)}</code></p>
        ${status.physical ? `<p>Physical NFT <code>${esc(status.physical)}</code></p>` : ""}
      </section>`);
      const canvas = root.querySelector("canvas")!;
      void QRCode.toCanvas(canvas, ipiRequest(vault), { errorCorrectionLevel: "M", margin: 4, width: 256 }).catch(() => canvas.replaceWith("QR code unavailable"));
    } else if (view === "nfts") {
      frame(common + '<div data-nft-root></div>');
      bindSharedItems(root.querySelector("[data-nft-root]")!, api, status, review, disabled, initial);
      initial = undefined;
    } else {
      frame(common + overview(status, Boolean(api.incoming)));
      if (api.incoming) bindIncoming(vault, { digital: status.digital, load: page => api.incoming(card, vault, page) });
      void history(root, api, status);
      void detectImports(root.querySelector("[data-imports]")!, api, status);
    }
  }

  async function load(vault?: string) {
    if (busy || signing) return;
    pending = active = undefined;
    const request = ++generation;
    frame('<p role="status">Checking wallet access…</p>');
    try {
      const current = await api.status(card, vault);
      if (!root.isConnected || request !== generation) return;
      if (current.chainId !== IPI_CHAIN_ID) throw new Error(`The wallet must use ${IPI_NETWORK_NAME}.`);
      if (current.card !== card || (vault && current.vault !== vault)) throw new Error("Wallet changed. Refresh to check access.");
      active = current;
      show(current);
    } catch (reason) {
      if (!root.isConnected || request !== generation) return;
      frame(`${receipt ? `<p>Confirmed transaction <code>${esc(receipt.txHash)}</code> for wallet <code>${esc(receipt.vault)}</code></p>` : ""}
        <section class="form-panel"><h2>Check wallet access</h2><button class="button" data-command="refresh">Refresh</button>${attach}</section>`);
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
      frame(reviewForm(next, unlocked));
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
      frame('<div><button class="button" data-command="refresh">Refresh wallet</button></div>');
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

  root.addEventListener("change", async event => {
    const image = event.target;
    if (!(image instanceof HTMLInputElement) || image.type !== "file" || !image.files?.length || !image.form?.matches("[data-action=attach]")) return;
    const form = image.form;
    const input = form.querySelector<HTMLInputElement>("[name=address]")!;
    const file = image.files[0];
    image.value = "";
    input.value = "";
    form.inert = true;
    try {
      const address = parseSharedLink(await readQrImage(file));
      if (!form.isConnected) return;
      input.value = address;
      root.querySelector("[role=alert]")!.textContent = "";
    } catch (reason) {
      if (form.isConnected) showError(reason);
    } finally { form.inert = false; }
  });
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
    frame('<p>Card locked. <button class="button" data-command="refresh">Refresh wallet</button></p>');
  });
  root.addEventListener("shared-refresh", () => void load());
  // Quiet updates for another card's activity. Foreground navigation, paging,
  // signing and edits win even if they started while a response was in flight.
  async function sync() {
    const snapshot = active;
    const idle = () => root.isConnected && document.visibilityState === "visible" && snapshot === active &&
      !signing && !busy && !pending && !root.querySelector("details[open], [data-paged], [data-editor], input:checked, textarea, input:focus, [role=alert]:not(:empty), [data-action=deposit] input:not(:placeholder-shown)");
    if (!idle() || syncing || !snapshot || !snapshot.vault || snapshot.role !== "member" || snapshot.pendingHash ||
        (view !== "overview" && view !== "nfts")) return;
    syncing = true;
    try {
      const state = await api.status(card);
      if (!idle() || state.card !== card) return;
      if (state.chainId !== IPI_CHAIN_ID) {
        active = undefined;
        frame('<button class="button" data-command="refresh">Refresh wallet</button>');
        showError(new Error(`The wallet must use ${IPI_NETWORK_NAME}.`));
        return;
      }
      if (state.vault !== snapshot.vault || state.role !== "member" || state.pendingHash || state.notice) {
        active = state;
        show(state);
        return;
      }
      if (view === "overview") {
        const total = root.querySelector(".portfolio-value")!;
        total.textContent = formatIpi(state.balance);
        total.classList.toggle("precise", total.textContent.length > 14);
        root.querySelector("[data-card-balance]")!.textContent = formatIpi(state.cardBalance);
        root.querySelector(".shared-members span")!.textContent = `${state.members.length} active card${state.members.length === 1 ? "" : "s"}`;
        await history(root, api, state, [], idle);
        if (idle()) await detectImports(root.querySelector("[data-imports]")!, api, state);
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
}
