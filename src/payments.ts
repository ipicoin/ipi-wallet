import type { EvmCurrency } from "../electron/evm-types";
import { nativeCoin, parseTag, validMemo, type NativeCoin } from "../electron/native-coins";
import type { MainnetReview, MainnetResult, PaymentTarget } from "../electron/mainnet-types";
import type { CheckoutReview, CheckoutOutcome } from "../electron/wallet-types";
import { deriveCardCredential } from "./card-kdf";
import { escapeHtml as html, formatIpi, formatUnits } from "./format";
import { parseIpiRequest, qrLines, QrParts, readQrImage } from "./payment-qr";
import { attachRecipients, type OpenSend, paymentError } from "./recipients";

type Profile = Pick<AccountStatus, "credentialSalt" | "profile">;
type PaymentAction = (credential: string, salt: string) => Promise<void>;
const field = (name: string, value: string) => `<span>${name}</span><strong>${html(value)}</strong>`;

// Only the active review may present this form. Derive a credential for the
// selected profile after explicit confirmation and never store a password.
function confirmPayment(
  container: HTMLElement, profile: Profile, expiresAt: number, label: string,
  execute: PaymentAction, cancel: () => void, mainnet = false,
): void {
  container.innerHTML = `<form class="authorize-payment">
    <p>Review expires at ${html(new Date(expiresAt).toLocaleTimeString())}.</p>
    ${mainnet ? '<label class="risk-check"><input type="checkbox" required> I checked the network, asset, address and amount. This sends real funds on Mainnet.</label>' : ""}
    <label>Card Password<input type="password" minlength="10" maxlength="128" autocomplete="off" required></label>
    <div class="inline-actions"><button class="button primary">${html(label)}</button>
    <button class="button secondary" type="button">Cancel</button></div>
    <div class="dialog-error" role="alert"></div></form>`;
  const form = container.querySelector("form")!;
  const password = form.querySelector<HTMLInputElement>('[type="password"]')!;
  const submit = form.querySelector("button")!;
  const back = form.querySelector<HTMLButtonElement>('[type="button"]')!;
  const error = form.querySelector(".dialog-error")!;
  back.onclick = cancel;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = back.disabled = true;
    const value = password.value;
    password.value = "";
    submit.textContent = "Verifying…";
    try {
      if (!profile.credentialSalt || Date.now() >= expiresAt) throw new Error("Review expired. Verify the request again.");
      const credential = await deriveCardCredential(value, profile.profile, profile.credentialSalt);
      if (!form.isConnected) return;
      if (Date.now() >= expiresAt) throw new Error("Review expired. Verify the request again.");
      await execute(credential, profile.credentialSalt);
    } catch (cause) {
      error.textContent = paymentError(cause);
      submit.hidden = password.parentElement!.hidden = true;
      back.disabled = false;
      back.textContent = "Back to review";
    }
  };
}

const ethereum: EvmCurrency = {
  chainId: 1, name: "Ethereum", nativeSymbol: "ETH", contract: null, symbol: "ETH", decimals: 18,
};
type MainnetProfile = Pick<ChainAccountStatus, "chain" | "address">;

type Selection = EvmCurrency | NativeCoin;

function selectedAsset(chain: MainnetReview["chain"], selected?: Selection) {
  const coin = selected && "id" in selected ? selected : undefined;
  const evm = !coin && chain === "ethereum" ? selected && "chainId" in selected ? selected : ethereum : undefined;
  const symbol = coin?.symbol ?? evm?.symbol ?? "BTC";
  const decimals = coin?.decimals ?? evm?.decimals ?? 8;
  const name = coin ? coin.name + " Mainnet" : evm ? `${evm.name} Mainnet · Chain ID ${evm.chainId}` : "Bitcoin Mainnet";
  return { coin, evm, symbol, decimals, name };
}

function selector(asset?: Selection, tag?: number, memo?: string): [PaymentTarget?] {
  if (!asset) return [];
  if ("id" in asset && memo !== undefined) return [{ native: asset.id, memo }];
  if ("id" in asset) return [tag === undefined ? { native: asset.id } : { native: asset.id, tag }];
  return [{ chainId: asset.chainId, contract: asset.contract }];
}

export function mainnetPanel(chain: MainnetReview["chain"], ready: boolean, asset?: Selection): string {
  const { coin, name, evm, symbol: ticker } = selectedAsset(chain, asset);
  const symbol = html(ticker);
  return `<div class="send-layout" id="mainnet">
    <section class="form-panel" data-plan>
    <h3>${html(name)}</h3>
    ${evm?.contract ? `<p>Token contract</p><code>${html(evm.contract)}</code>` : ""}
    <p>${coin ? html(coin.instructions) : evm ? `Send ${symbol} to an ordinary account on this network. Fees are paid in ${html(evm.nativeSymbol)}.` :
      "One confirmed input. Use a native SegWit bc1q recipient. Change returns to this card."}</p>
    ${ready ? `<form id="mainnet-form">
      <label>Recipient address<input id="send-recipient" autocomplete="off" spellcheck="false" maxlength="90" placeholder="${html(coin?.hint ?? (evm ? "0x…" : "bc1q…"))}" required></label>
      ${coin?.id === "xrp" ? '<label>Destination tag (optional)<input id="send-tag" name="tag" autocomplete="off" inputmode="numeric" placeholder="Leave empty only if no tag is required"></label>' : ""}
      ${coin?.cosmosChain ? `<label>Public memo (optional)<input id="send-memo" name="memo" autocomplete="off" spellcheck="false" placeholder="Exact reference required by the recipient"></label>
      <p>The provider sees the memo during simulation. Never enter a password or private information.</p>` : ""}
      <label>Amount in ${symbol}<input name="amount" inputmode="decimal" maxlength="80" autocomplete="off" required></label>
      <button class="button primary wide" disabled>Review ${symbol} transfer</button>
      <div class="dialog-error" role="alert"></div></form>` : "<p>Connect an initialized card to prepare a transfer.</p>"}
    </section>
    <section class="transfer-history"><h2>Session activity</h2>
      <p data-mode></p><div data-mainnet-history></div></section>
  </div>`;
}

function matchesSelection(row: MainnetReview, profile: MainnetProfile, selected?: Selection): boolean {
  if (!profile.address || row.chain !== profile.chain || row.sender !== profile.address) return false;
  if (selected && "id" in selected) {
    return selected.profile === row.chain && row.coin?.native === selected.id && !row.asset &&
      (selected.id === "xrp" || row.coin.tag === undefined) &&
      (row.coin.memo === undefined || (!!selected.cosmosChain && validMemo(row.coin.memo)));
  }
  if (row.coin) return false;
  if (row.chain === "bitcoin") return selected === undefined && row.asset === undefined;
  if (row.asset === undefined) return selected === undefined;
  const expected = selected ?? ethereum;
  const asset = row.asset;
  return asset.chainId === expected.chainId && asset.contract === expected.contract &&
    asset.symbol === expected.symbol && asset.decimals === expected.decimals &&
    asset.nativeSymbol === expected.nativeSymbol && asset.name === expected.name;
}

export function mainnetReview(
  review: MainnetReview, profile: MainnetProfile, recipient: string, amount: string, selected?: Selection, tag?: number, memo?: string,
): string {
  const { coin, name, symbol, decimals, evm } = selectedAsset(profile.chain, selected);
  const [whole, fraction = ""] = amount.split(".");
  const sameRecipient = evm ? review.recipient.toLowerCase() === recipient.toLowerCase() : review.recipient === recipient;
  if (!matchesSelection(review, profile, selected) || review.coin?.tag !== tag || review.coin?.memo !== memo || !sameRecipient || !/^\d+(?:\.\d+)?$/.test(amount) ||
      fraction.length > decimals || BigInt(whole + fraction.padEnd(decimals, "0")).toString() !== review.amount ||
      BigInt(review.amount) <= 0n || BigInt(review.fee) <= 0n ||
      review.total !== (BigInt(review.fee) + (evm?.contract ? 0n : BigInt(review.amount))).toString()) {
    throw new Error("The review does not match this transfer. Check the details and try again.");
  }
  const expiry = Date.parse(review.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error("Review expired. Verify the request again.");
  const native = (units: string) => formatUnits(units, evm ? 18 : decimals, evm?.nativeSymbol ?? symbol);
  const estimate = coin?.id === "tron";
  return `<h3>Review ${html(symbol)} transfer</h3>
    <div class="review">${field("Network", name)}
    ${evm?.contract ? field("Token contract", evm.contract) : ""}
    ${field("From", review.sender)}${field("Recipient", review.recipient)}
    ${coin ? field("Card profile", coin.profile === "ethereum" ? "Ethereum" : "Bitcoin") : ""}
    ${coin?.id === "xrp" ? field("Destination tag", tag === undefined ? "None" : String(tag)) : ""}
    ${coin?.cosmosChain ? `<span>Public memo</span><strong class="public-memo">${memo === undefined ? "No memo" : html(JSON.stringify(memo))}</strong>` : ""}
    ${field("Amount", formatUnits(review.amount, decimals, symbol))}
    ${field(estimate ? "Estimated fee" : "Maximum fee", native(review.fee))}
    ${field(estimate ? "Estimated total" : evm?.contract ? "Native debit up to" : "Total up to", native(review.total))}</div>
    ${review.details.map(line => `<p>${html(line)}</p>`).join("")}<div data-authorization></div>`;
}

function mainnetReceipt(row: MainnetResult): string {
  const { name, coin, evm, decimals, symbol } = selectedAsset(row.chain, row.coin ? nativeCoin(row.coin.native) : row.asset);
  const amount = formatUnits(row.amount, decimals, symbol);
  return `<article class="payment-result"><strong>${row.state === "submitted" ? "Submitted · Awaiting confirmation" : "Submission uncertain"}</strong>
    <p>${html(name)}</p>
    ${coin?.id === "xrp" ? `<p>Destination tag · ${html(row.coin?.tag ?? "None")}</p>` : ""}
    ${row.coin?.memo ? `<p>Public memo <code class="public-memo">${html(JSON.stringify(row.coin.memo))}</code></p>` : ""}
    ${evm?.contract ? `<p>Token contract <code>${html(evm.contract)}</code></p>` : ""}
    <p>${html(amount)} to <code>${html(row.recipient)}</code></p>
    <code>${html(row.txHash)}</code><p>Save this ID and check it independently before sending again.</p></article>`;
}

export async function bindMainnet(
  owner: string, profile: ChainAccountStatus, restart: () => void, refresh: () => void, asset?: Selection,
): Promise<void> {
  const root = document.querySelector<HTMLElement>("#mainnet")!;
  const panel = root.querySelector<HTMLElement>("[data-plan]")!;
  const history = root.querySelector<HTMLElement>("[data-mainnet-history]")!;
  const form = root.querySelector<HTMLFormElement>("form");
  const { chain } = profile;
  const target = selector(asset);
  const bridge = window.ipiDesktop.payments;
  let enabled = false;
  async function load(): Promise<void> {
    try {
      const rows = await bridge.mainnetHistory(chain, ...target);
      history.innerHTML = rows.filter(row => matchesSelection(row, profile, asset)).map(mainnetReceipt).join("") ||
        "No transfers for this asset this session.";
    } catch { history.textContent = "Session activity unavailable."; }
  }
  void load();
  if (form && (!asset || ("chainId" in asset && asset.chainId === 1 && asset.contract === null))) void attachRecipients(form, owner, chain);
  try { enabled = await bridge.mainnetEnabled(...target) === true; } catch { /* Preview only. */ }
  root.querySelector("[data-mode]")!.textContent = enabled
    ? "Real funds. Check the recipient independently. Wallet keeps these IDs only for this session."
    : "Preview only. You can check the fee. Signing is disabled for this asset.";
  if (!form || !root.isConnected) return;
  const submit = form.querySelector("button")!;
  submit.disabled = false;
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const error = form.querySelector(".dialog-error")!;
    error.textContent = "";
    const recipient = form.querySelector<HTMLInputElement>("#send-recipient")!.value.trim();
    const amount = form.querySelector<HTMLInputElement>('[name="amount"]')!.value.trim();
    const controls = form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>("input,select,button");
    controls.forEach(item => { item.disabled = true; });
    try {
      const tag = parseTag(form.querySelector<HTMLInputElement>("#send-tag")?.value ?? "");
      const memo = form.querySelector<HTMLInputElement>("#send-memo")?.value || undefined;
      if (memo !== undefined && !validMemo(memo)) {
        throw new Error("Use up to 128 printable ASCII characters without outer spaces in the public memo.");
      }
      const instruction = selector(asset, tag, memo);
      const review = await bridge.reviewMainnet(chain, recipient, amount, ...instruction);
      if (!form.isConnected) return;
      panel.innerHTML = mainnetReview(review, profile, recipient, amount, asset, tag, memo);
      const auth = panel.querySelector<HTMLElement>("[data-authorization]")!;
      if (!enabled) {
        auth.innerHTML = '<button class="button secondary" type="button">Close preview</button>';
        auth.querySelector("button")!.onclick = restart;
        return;
      }
      confirmPayment(auth, profile, Date.parse(review.expiresAt), "Sign and send on Mainnet", async (credential, salt) => {
        const result = await bridge.executeMainnet(chain, review.reviewId, credential, salt, ...instruction);
        if (!panel.isConnected) return;
        if (result.reviewId !== review.reviewId || !matchesSelection(result, profile, asset) ||
            result.coin?.tag !== tag || result.coin?.memo !== memo || result.recipient !== review.recipient || result.amount !== review.amount) {
          throw new Error("Submission uncertain. Check the transaction independently before sending again.");
        }
        panel.innerHTML = mainnetReceipt(result) + '<button class="button secondary">Done</button>';
        panel.querySelector("button")!.onclick = restart;
        refresh();
      }, restart, true);
    } catch (cause) {
      error.textContent = paymentError(cause);
      controls.forEach(item => { item.disabled = false; });
    }
  };
}

export const checkoutView = `<div id="checkout" class="send-layout">
  <section class="form-panel" data-checkout-form>
    <h3>Payment request</h3>
    <p>Read an IPI Testnet payment code or a signed Checkout V2 request. Add QR images in any order, or paste one part per line.</p>
    <form id="read-qr">
      <label>QR images<input type="file" id="qr-files" multiple accept="image/png,image/jpeg,image/webp"></label>
      <label>Or paste the QR contents or terminal JSON<textarea id="qr-text" spellcheck="false" rows="5" maxlength="185500" placeholder="ipi1… or IPIQR3:…"></textarea></label>
      <div class="inline-actions"><button class="button primary">Read request</button>
      <button type="reset" class="button secondary">Clear</button></div>
      <p role="status"></p><div class="dialog-error" role="alert"></div>
    </form>
  </section>
  <section class="transfer-history"><h2>Checkout receipts</h2>
    <p>Verify settlement here without signing again. A transaction ID alone cannot confirm a purchase.</p>
    <div data-recovery></div>
    <div data-receipts></div><p role="status"></p></section>
  </div>`;

function receipt(row: CheckoutOutcome, index: number): string {
  const labels = {
    pending: "Awaiting confirmation", rejected: "Rejected", failed: "Failed on-chain",
    unverified: "In block · Settlement unverified", settled: "Settlement verified",
  };
  return `<article class="payment-result">
    <strong>${labels[row.state]}</strong><p>${html(row.checkoutId)}
    ${row.height ? " · Block " + html(row.height) : ""}${row.code ? " · Code " + html(row.code) : ""}</p>
    <code>${html(row.txHash)}</code>
    ${row.state === "pending" || row.state === "unverified"
      ? `<button class="button secondary" data-check="${index}">Check settlement</button>` : ""}
    </article>`;
}

function checkoutDetails({ request: r, fee, total }: CheckoutReview): string {
  return `<h3>Review checkout</h3>
    <p>Verified terminal · ${html(r.chain_id)}</p>
    <div class="review">${field("Merchant", r.merchant_id)}${field("Pay to", r.merchant_address)}
    ${field("Buyer", r.buyer)}${field("Terminal", r.terminal_id)}${field("Terminal key", r.terminal_key_id)}
    ${field("Checkout", r.checkout_id)}</div>
    <h4>Items · ${r.products.length}</h4>
    ${r.products.map(item => `<div class="checkout-item"><strong>${html(item.product_id)}</strong>
      <span>${html(formatIpi(item.line_total))}</span><small>Tag ${html(item.tag_uid)} · Owner verified</small></div>`).join("")}
    <div class="review">${field("Subtotal", formatIpi(r.total_amount))}${field("Network fee", formatIpi(fee))}
    ${field("Total debit", formatIpi(total))}</div><div data-authorization></div>`;
}

export function bindCheckout(account: AccountStatus, send: OpenSend, restart: () => void, afterSign: () => void): void {
  if (!account.address) return;
  const buyer = account.address;
  const root = document.querySelector<HTMLElement>("#checkout")!;
  const panel = root.querySelector<HTMLElement>("[data-checkout-form]")!;
  const form = panel.querySelector("form")!;
  const input = form.querySelector("textarea")!;
  const images = form.querySelector("input")!;
  const submit = form.querySelector("button")!;
  const status = form.querySelector("[role=status]")!;
  const error = form.querySelector("[role=alert]")!;
  const receipts = root.querySelector<HTMLElement>("[data-receipts]")!;
  const feedback = root.querySelector(".transfer-history [role=status]")!;
  const bridge = window.ipiDesktop.payments;
  let parts = new QrParts();
  let revision = 0;
  let refreshId = 0;
  async function load(): Promise<void> {
    const id = ++refreshId;
    try {
      const rows = await bridge.checkoutHistory(buyer);
      if (id !== refreshId || !root.isConnected) return;
      receipts.innerHTML = rows.map(receipt).join("") || "No checkout payments this session.";
      receipts.querySelectorAll<HTMLButtonElement>("[data-check]").forEach(button => {
        button.onclick = async () => {
          button.disabled = true;
          feedback.textContent = "Checking the indexed transaction and settlement…";
          try {
            const result = await bridge.checkCheckout(buyer, rows[Number(button.dataset.check)].checkoutId);
            feedback.textContent = result.state === "settled" ? "Settlement verified." : "Status updated.";
          } catch {
            feedback.textContent = "Settlement could not be verified yet. Keep the transaction ID and check again later.";
          }
          await load();
        };
      });
    } catch { receipts.textContent = "Receipts unavailable."; }
  }
  void load();
  function missingParts(): string {
    const missing = parts.missing();
    if (!missing.length) return "";
    const next = missing.slice(0, 8).join(", ");
    return `Add ${missing.length === 1 ? "part" : "parts"} ${next}${missing.length > 8 ? "…" : "."}`;
  }
  form.onreset = () => {
    revision++;
    parts = new QrParts();
    error.textContent = status.textContent = "";
    images.disabled = input.disabled = submit.disabled = false;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const current = ++revision;
    const files = Array.from(images.files ?? []);
    const raw = input.value.trim();
    submit.disabled = input.disabled = images.disabled = true;
    status.textContent = "Reading request…";
    error.textContent = "";
    try {
      if ((!!files.length === !!raw) || files.length > 128) throw new Error("Choose QR images or enter one payment request");
      const frames = files.length ? [] : qrLines(raw);
      for (const file of files) {
        const content = await readQrImage(file);
        if (revision !== current || !form.isConnected) return;
        frames.push(content.trim());
      }
      const { text, count, total } = await parts.addBatch(frames);
      if (!form.isConnected || revision !== current) return;
      if (!text) {
        status.textContent = `Read ${count} of ${total} parts. ${missingParts()}`;
        input.value = images.value = "";
        return;
      }
      if (/^ipi1|^ipi:/i.test(text)) {
        const { address, amount } = parseIpiRequest(text);
        return send("ipi", address, amount);
      }
      status.textContent = "Checking the terminal signature, ownership and replay records…";
      const review = await bridge.reviewCheckout(text);
      if (!form.isConnected || revision !== current) return;
      panel.innerHTML = checkoutDetails(review);
      const auth = panel.querySelector<HTMLElement>("[data-authorization]")!;
      if (!account.cardConnected) {
        auth.textContent = "Connect this card and verify the request again to sign.";
        return;
      }
      confirmPayment(auth, account, review.expiresAt, "Sign and pay", async (credential, salt) => {
        const result = await bridge.executeCheckout(review.reviewId, credential, salt);
        if (!root.isConnected) return;
        afterSign();
        panel.innerHTML = `<h3>${result.state === "rejected" ? "Checkout rejected" : "Checkout submitted"}</h3><p>${html(result.checkoutId)}</p>
          <p>See Checkout receipts for the transaction status.</p><button class="button secondary">Read another request</button>`;
        panel.querySelector("button")!.onclick = restart;
        await load();
      }, restart);
    } catch (cause) {
      if (current !== revision) return;
      status.textContent = missingParts();
      error.textContent = paymentError(cause);
    } finally {
      if (current === revision) submit.disabled = input.disabled = images.disabled = false;
    }
  };
}
