import "./styles.css";
import { mount, unmount } from "svelte";
import Shell from "./Shell.svelte";
import Card from "./Card.svelte";
import { type AssetSelector } from "./icons";
import { bindShared, sharedCopy } from "./shared";
import { formatIpi, formatNative } from "./format";
import type { OpenSend } from "./recipients";
import { IPI_NETWORK_NAME, IPI_CHAIN_ID } from "../electron/ipi-network";
import { ipiRequest } from "./payment-qr";
import { deriveCardCredential } from "./card-kdf";
import { initializeProfiles, planProfiles, type WalletStatus } from "./card-initialization";
import QRCode from "qrcode";

type ThemeName = "dark" | "light";
const previewTheme = new URLSearchParams(location.search).get("theme");
const savedTheme = localStorage.getItem("ipi-wallet-theme");
let theme: ThemeName = previewTheme === "light" || (previewTheme !== "dark" && savedTheme === "light") ? "light" : "dark";
document.documentElement.dataset.theme = theme;

// Browser-only preview used by Vite and visual regression screenshots. The
// packaged Electron app always receives the real, isolated API from preload.
if (!window.ipiDesktop) {
  const previewAllowed = location.protocol === "http:" && location.hostname === "127.0.0.1" && location.port === "5173";
  if (!previewAllowed) throw new Error("The secure IPI Wallet desktop bridge is unavailable");
  const desktopOnly = async (): Promise<never> => { throw new Error("Open IPI Wallet on Linux to use this feature"); };
  window.ipiDesktop = {
    portfolio: desktopOnly,
    assets: { catalog: desktopOnly, nfts: async () => null, nativeAddresses: desktopOnly, copyNative: desktopOnly, solanaTokens: desktopOnly, evmBalance: desktopOnly, watchBalance: desktopOnly },
    cardContacts: {
      info: async () => ({ state: "missing" }), initialize: desktopOnly, unlock: desktopOnly,
      save: desktopOnly, remove: desktopOnly, lock: async () => {}, onLocked: () => () => undefined,
    },
    payments: {
      recovery: desktopOnly, setRecovery: desktopOnly,
      incoming: desktopOnly, contacts: desktopOnly, saveContact: desktopOnly, removeContact: desktopOnly,
      mainnetEnabled: async () => false, reviewMainnet: desktopOnly, executeMainnet: desktopOnly, mainnetHistory: async () => [],
      reviewCheckout: desktopOnly, executeCheckout: desktopOnly, checkCheckout: desktopOnly, checkoutHistory: async () => [],
    },
    getNetworkStatus: async () => ({ checkedAt: new Date().toISOString(), cosmos: { online: false, height: null, error: "Desktop only" } }),
    openExternal: async (url) => { window.open(url, "_blank", "noopener,noreferrer"); },
    copyAddress: async (address) => navigator.clipboard.writeText(address),
    logout: async () => ({ closed: true }),
    planProfiles: desktopOnly,
    verifyProfile: async () => { throw new Error("Card verification is available in the Linux application"); },
    getWalletStatus: async () => ({
      account: { exists: false, installed: false, cardConnected: false, address: null, publicKey: null, reader: "Browser preview", profile: "none", credentialSalt: null, security: { supported: false, state: "disconnected", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false },
      chains: {
        ethereum: { chain: "ethereum", installed: false, initialized: false, address: null, publicKey: null, reader: "Browser preview", profile: "none", credentialSalt: null, authCounter: null, security: { supported: false, state: "unavailable", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false },
        bitcoin: { chain: "bitcoin", installed: false, initialized: false, address: null, publicKey: null, reader: "Browser preview", profile: "none", credentialSalt: null, authCounter: null, security: { supported: false, state: "unavailable", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false },
      },
    }),
    initializeChain: async () => { throw new Error("Chain initialization is available in the Linux application"); },
    recoverChainPassword: async () => { throw new Error("Card recovery is available in the Linux application"); },
    unlockChain: async () => { throw new Error("Card security is available in the Linux application"); },
    changeChainPassword: async () => { throw new Error("Card security is available in the Linux application"); },
    lockChain: async () => { throw new Error("Card security is available in the Linux application"); },
    getChainBalance: async (chain, address) => ({ chain, address, amount: "0" }),
    initializeCard: async () => { throw new Error("Card initialization is available in the Linux application"); },
    recoverCardPassword: async () => { throw new Error("Card recovery is available in the Linux application"); },
    unlockCard: async () => { throw new Error("Card security is available in the Linux application"); },
    changeCardPassword: async () => { throw new Error("Card security is available in the Linux application"); },
    lockCard: async () => { throw new Error("Card security is available in the Linux application"); },
    onCardChanged: () => () => undefined,
    onSecurityLocked: () => () => undefined,
    getBalance: async (address) => ({ address, amount: "0" }),
    reviewSend: async () => { throw new Error("Send is available in the Linux application"); },
    executeSend: async () => { throw new Error("Send is available in the Linux application"); },
    listCardTransfers: async () => [],
    inspectTransfer: desktopOnly,
    recheckCardTransfer: async () => { throw new Error("Transfer history is available in the Linux application"); },
    copyTransactionHash: async () => { throw new Error("Transfer history is available in the Linux application"); },
    getVaultConfiguration: async () => ({ available: false, codeId: null, chainId: IPI_CHAIN_ID, relayAvailable: false, relayCodeId: null, relayCount: 5 }),
    getVaultStatus: async () => { throw new Error("This service is unavailable"); },
    getVaultRelayPoolStatus: async () => { throw new Error("This service is unavailable"); },
    reviewVaultCreate: async () => { throw new Error("This service is unavailable"); },
    reviewVaultInvite: async () => { throw new Error("This service is unavailable"); },
    reviewVaultAccept: async () => { throw new Error("This service is unavailable"); },
    reviewVaultCancel: async () => { throw new Error("This service is unavailable"); },
    reviewVaultRemove: async () => { throw new Error("This service is unavailable"); },
    reviewVaultRelaySetup: async () => { throw new Error("This service is unavailable"); },
    reviewVaultRelayTransfer: async () => { throw new Error("This service is unavailable"); },
    executeVaultAction: async () => { throw new Error("This service is unavailable"); },
  };
}

export type ViewName = "overview" | "nfts" | "contacts" | "send-card" | "receive-card" | "cards" | "checkout" | "hardware" | "security" | "settings";
let account: AccountStatus = { exists: false, installed: false, cardConnected: false, address: null, publicKey: null, reader: "", profile: "none", credentialSalt: null, security: { supported: false, state: "disconnected", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false };
const unavailableChain = (chain: "ethereum" | "bitcoin"): ChainAccountStatus => ({ chain, installed: false, initialized: false, address: null, publicKey: null, reader: "", profile: "none", credentialSalt: null, authCounter: null, security: { supported: false, state: "unavailable", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false });
let chainAccounts: Record<"ethereum" | "bitcoin", ChainAccountStatus> = { ethereum: unavailableChain("ethereum"), bitcoin: unavailableChain("bitcoin") };
const chainBalances: Record<"ethereum" | "bitcoin", string | null> = { ethereum: null, bitcoin: null };
let cardRevision = 0;
let checkingCard = false;
let selectedAsset: AssetSelector = "ipi";
let balanceAmount: string | null = null;
let lastNetwork: NetworkStatus | null = null;
let balanceRequest: symbol | null = null;
let balanceStale = false;
let chainBalanceRequest: symbol | null = null;
let cardRecoveryInProgress = false;
let securityToast = "";
let securityToastTimer: number | undefined;
const BALANCE_REFRESH_INTERVAL_MS = 5_000;
const CARD_RECOVERY_INTERVAL_MS = 3_000;
const REVIEW_EXECUTION_MARGIN_MS = 5_000;

const viewCopy: Record<ViewName, { title: string; description: string }> = {
  overview: { title: "Your wallet", description: "Assets authorized by your IPI Card." },
  nfts: { title: "My NFTs", description: `Digital collectibles owned by your IPI address on ${IPI_NETWORK_NAME}.` },
  "send-card": { title: "Send from card", description: "Choose an asset, then review the recipient and network fee before signing." },
  "receive-card": { title: "Receive on card", description: "The public addresses derived from the active physical card." },
  cards: { title: "Cards", description: "Active cards and invitations for this wallet." },
  contacts: { title: "Contacts", description: "Save recipients for this card. Check the full destination before each signature." },
  checkout: { title: "Pay by QR", description: `Read a transfer request for ${IPI_NETWORK_NAME} and check its details before signing.` },
  hardware: { title: "IPI Card", description: "Three card profiles protect your accounts across networks." },
  security: { title: "Security", description: "Unlock the card or change its password-protected credential." },
  settings: { title: "Settings", description: "Network, privacy and developer options." },
};

const shared = window.ipiDesktop.shared;
if (shared) Object.assign(viewCopy, sharedCopy);
const navItems: Array<{ id: ViewName; label: string }> = shared ? [
  { id: "overview", label: "Overview" },
  { id: "send-card", label: "Send" },
  { id: "receive-card", label: "Receive" },
  { id: "nfts", label: "My NFTs" },
  { id: "cards", label: "Cards" },
  { id: "hardware", label: "IPI Card" },
  { id: "security", label: "Security" },
] : [
  { id: "overview", label: "Overview" },
  { id: "nfts", label: "My NFTs" },
  { id: "send-card", label: "Send from card" },
  { id: "receive-card", label: "Receive on card" },
  { id: "contacts", label: "Contacts" },
  { id: "checkout", label: "Pay by QR" },
  { id: "hardware", label: "IPI Card" },
  { id: "security", label: "Security" },
  { id: "settings", label: "Settings" },
];

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("Application root is missing");

mount(Shell, { target: app, props: { navItems, shared: !!shared, navigate: renderView } });

const viewRoot = document.querySelector<HTMLDivElement>("#view-root")!;
// Every card snapshot owns its controls, including any forms in a pending review.
let disposeView: (() => void) | undefined;
let cardView: ReturnType<typeof Card> | undefined;
function clearView() {
  disposeView?.();
  disposeView = cardView = undefined;
  viewRoot.replaceChildren();
}
const formatHeight = (height: number | null) => height === null ? "Unavailable" : height.toLocaleString("en-US");
export type AssetDetails = ReturnType<typeof assetDetails>;
function assetDetails(asset: AssetSelector = selectedAsset) {
  if (asset === "ipi") {
    return {
    asset, symbol: "IPI", name: "IPI", network: `${IPI_NETWORK_NAME} · Personal card`, chain: IPI_CHAIN_ID,
    initialized: account.exists, installed: account.installed, address: account.address,
    balance: balanceAmount, formattedBalance: account.exists && balanceAmount !== null ? formatIpi(balanceAmount) : "— IPI",
    profile: account.profile, credentialSalt: account.credentialSalt, security: account.security, unlocked: account.unlocked,
    };
  }
  const chain = chainAccounts[asset];
  const isEthereum = asset === "ethereum";
  const balance = chainBalances[asset];
  return {
    asset, symbol: isEthereum ? "ETH" : "BTC", name: isEthereum ? "Ethereum" : "Bitcoin",
    network: isEthereum ? "Ethereum Mainnet" : "Bitcoin Mainnet", chain: isEthereum ? "1" : "Bitcoin",
    initialized: chain.initialized, installed: chain.installed, address: chain.address,
    balance, formattedBalance: chain.initialized && balance !== null ? formatNative(asset, balance) : `— ${isEthereum ? "ETH" : "BTC"}`,
    profile: chain.profile, credentialSalt: chain.credentialSalt, security: chain.security, unlocked: chain.unlocked,
  };
}
function friendlyError(cause: unknown, fallback: string): string {
  if (!(cause instanceof Error)) return fallback;
  const message = cause.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "");
  return `Error: ${message}`;
}

function renderReceiveQr(address: string): void {
  const canvas = document.querySelector<HTMLCanvasElement>("#receive-qr");
  if (!canvas) return;
  void QRCode.toCanvas(canvas, address, {
    errorCorrectionLevel: "M",
    margin: 4,
    width: 256,
    color: { dark: "#07101f", light: "#ffffff" },
  }).catch(() => {
    const frame = canvas.closest<HTMLElement>(".qr-frame");
    if (!frame) return;
    frame.classList.add("failed");
    frame.textContent = "Unable to generate QR code";
  });
}

const openSend: OpenSend = (asset, recipient, amount) => {
  selectedAsset = asset;
  renderView("send-card");
  const input = document.querySelector<HTMLInputElement>("#send-recipient");
  if (!input) return;
  const preview = input.closest("details");
  if (preview) preview.open = true;
  input.value = recipient;
  if (amount) document.querySelector<HTMLInputElement>("#send-amount")!.value = amount;
  input.focus();
};

function renderView(view: ViewName, latest?: CardTransfer, imports?: "personal" | "personalPhysical"): void {
  if (document.querySelector('#contacts-view[data-storage="card"]')) void window.ipiDesktop.cardContacts?.lock();
  const copy = viewCopy[view];
  const content = document.querySelector<HTMLElement>(".content")!;
  const previousView = document.querySelector<HTMLElement>(".nav-item.active")?.dataset.view;
  content.classList.toggle("overview-layout", view === "overview");
  document.querySelector("#page-title")!.textContent = copy.title;
  document.querySelector("#page-description")!.textContent = copy.description;
  document.querySelectorAll<HTMLElement>(".nav-item").forEach(node => {
    const current = node.dataset.view === view;
    node.classList.toggle("active", current);
    if (current) node.setAttribute("aria-current", "page");
    else node.removeAttribute("aria-current");
  });
  if (previousView !== view) content.scrollTop = 0;
  // A new PC/SC event invalidates every address, including QR and copy actions.
  if (checkingCard) return;

  clearView();
  if (shared && view !== "hardware" && view !== "security") {
    disposeView = bindShared(viewRoot, shared, view, account, (target, source) => renderView(target, undefined, source),
      () => { account = { ...account, unlocked: false }; }, imports);
    return;
  }

  const assets = (["ipi", "ethereum", "bitcoin"] as const).map(asset => assetDetails(asset));
  const card = mount(Card, {
    target: viewRoot,
    props: { view, assets, active: assetDetails(), account, securityToast, openSend, chains: chainAccounts,
      unlock: handleUnlock, lock: lockSecurityTarget, changePassword: handlePasswordChange, recover: handleRecovery,
      chooseAsset: (asset: AssetSelector) => {
        selectedAsset = asset;
        renderView("overview");
        document.querySelector<HTMLElement>("#asset-select")?.focus({ preventScroll: true });
      },
      navigate: renderView, initialize: openAccountDialog, restart: () => renderView("send-card"), refresh: () => void refreshChainBalances(),
      caption: balanceCaption(), blockHeight: formatHeight(lastNetwork?.cosmos.height ?? null) },
  });
  cardView = card;
  disposeView = () => { void unmount(card); };
  if (view === "overview") {
    const copyWallet = document.querySelector<HTMLButtonElement>("#copy-wallet");
    const address = assetDetails().address;
    if (copyWallet && address) copyWallet.onclick = () => void copyAddressWithFeedback(address, copyWallet);
  }
  const value = document.querySelector(".portfolio-value");
  if (value) adjustBalanceSize(value);
  const active = assetDetails();
  const activeReceiveAddress = active.address;
  const receiveAddress = document.querySelector("#receive-address");
  if (receiveAddress) receiveAddress.textContent = activeReceiveAddress;
  if (receiveAddress && activeReceiveAddress) renderReceiveQr(selectedAsset === "ipi" ? ipiRequest(activeReceiveAddress) : activeReceiveAddress);
  const request = document.querySelector<HTMLFormElement>("#request-amount");
  if (request && activeReceiveAddress) {
    const input = request.querySelector("input")!;
    const clear = () => {
      request.querySelector("[role=alert]")!.textContent = "";
      document.querySelector("#qr-caption")!.textContent = `Scan to receive IPI on ${IPI_NETWORK_NAME}.`;
      renderReceiveQr(ipiRequest(activeReceiveAddress));
    };
    input.oninput = clear;
    request.onsubmit = event => {
      event.preventDefault();
      clear();
      const amount = input.value.trim();
      if (!amount) return;
      try {
        renderReceiveQr(ipiRequest(activeReceiveAddress, amount));
        document.querySelector("#qr-caption")!.textContent = `Requesting ${amount} IPI on ${IPI_NETWORK_NAME}`;
      } catch (error) {
        request.querySelector("[role=alert]")!.textContent = friendlyError(error, "Check the amount.");
      }
    };
  }
  const copyAddressButton = document.querySelector<HTMLButtonElement>("#copy-address");
  copyAddressButton?.addEventListener("click", () => activeReceiveAddress && void copyAddressWithFeedback(activeReceiveAddress, copyAddressButton));
  document.querySelectorAll<HTMLElement>("[data-asset]").forEach((button) => button.addEventListener("click", () => {
    selectedAsset = button.dataset.asset as AssetSelector;
    renderView("overview");
    document.querySelector<HTMLElement>(`[data-asset="${selectedAsset}"]`)?.focus({ preventScroll: true });
  }));
  document.querySelectorAll<HTMLElement>("[data-asset-switch]").forEach((button) => button.addEventListener("click", () => {
    const asset = button.dataset.assetSwitch as AssetSelector;
    selectedAsset = asset;
    renderView(view);
    document.querySelector<HTMLElement>(`[data-asset-switch="${selectedAsset}"]`)?.focus({ preventScroll: true });
  }));
  const sendForm = document.querySelector<HTMLFormElement>("#send-form");
  if (sendForm) {
    bindSendForm(sendForm, card.setReview);
  }
  if (account.address) void cardView?.showTransfers(account.address, () => void refreshBalance(true), latest);
}

async function handleUnlock(event: SubmitEvent): Promise<void> {
  event.preventDefault(); const error = document.querySelector("#security-error")!;
  const input = document.querySelector<HTMLInputElement>("#unlock-password")!;
  const password = input.value; input.value = "";
  try {
    const target = assetDetails("ipi");
    const credential = await deriveCardCredential(password, target.profile, target.credentialSalt);
    account = await window.ipiDesktop.unlockCard(credential, target.credentialSalt);
    renderView("security");
  }
  catch (cause) { error.textContent = friendlyError(cause, "Error: Unlock failed"); await refreshAccount(); }
}

async function handlePasswordChange(event: SubmitEvent): Promise<void> {
  event.preventDefault(); const error = document.querySelector("#security-error")!;
  const currentInput = document.querySelector<HTMLInputElement>("#current-password")!;
  const nextInput = document.querySelector<HTMLInputElement>("#new-password")!;
  const repeatInput = document.querySelector<HTMLInputElement>("#new-password-repeat")!;
  const current = currentInput.value; const next = nextInput.value; const repeated = repeatInput.value;
  currentInput.value = ""; nextInput.value = ""; repeatInput.value = "";
  if (next !== repeated) { error.textContent = "New passwords do not match"; return; }
  try {
    const { verify, write } = await planProfiles(window.ipiDesktop, { account, chains: chainAccounts }, "change");
    const credentials = await Promise.all(verify.map(async (target) => {
      const { asset } = target;
      const [oldCredential, nextCredential] = await Promise.all([
        deriveCardCredential(current, target.profile, target.credentialSalt),
        deriveCardCredential(next, target.profile, target.credentialSalt),
      ]);
      return { asset, target, oldCredential, nextCredential };
    }));
    // Validate the current password on every profile before changing any of them.
    for (const item of credentials) {
      if (item.asset === "ipi") account = await window.ipiDesktop.unlockCard(item.oldCredential, item.target.credentialSalt);
      else chainAccounts[item.asset] = await window.ipiDesktop.unlockChain(item.asset, item.oldCredential, item.target.credentialSalt);
    }
    for (const target of write) {
      const item = credentials.find(row => row.asset === target.asset)!;
      if (item.asset === "ipi") account = await window.ipiDesktop.changeCardPassword(item.oldCredential, item.nextCredential, item.target.credentialSalt);
      else chainAccounts[item.asset] = await window.ipiDesktop.changeChainPassword(item.asset, item.oldCredential, item.nextCredential, item.target.credentialSalt);
    }
    securityToast = "Card Password changed on every initialized profile";
    window.clearTimeout(securityToastTimer);
    securityToastTimer = window.setTimeout(() => { securityToast = ""; document.querySelector(".security-toast")?.remove(); }, 3_200);
    renderView("security");
  }
  catch (cause) { error.textContent = friendlyError(cause, "Error: Password change failed"); await refreshAccount(); }
}

async function handleRecovery(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  const error = document.querySelector("#security-error")!;
  const recoveryInput = document.querySelector<HTMLInputElement>("#recovery-password")!;
  const nextInput = document.querySelector<HTMLInputElement>("#recovery-new-password")!;
  const repeatInput = document.querySelector<HTMLInputElement>("#recovery-new-password-repeat")!;
  const recoveryPassword = recoveryInput.value;
  const nextPassword = nextInput.value;
  const repeated = repeatInput.value;
  recoveryInput.value = ""; nextInput.value = ""; repeatInput.value = "";
  if (nextPassword !== repeated) { error.textContent = "New passwords do not match"; return; }
  if (recoveryPassword.normalize("NFKC") === nextPassword.normalize("NFKC")) { error.textContent = "Recovery Password and Card Password must be different"; return; }
  try {
    const { write } = await planProfiles(window.ipiDesktop, { account, chains: chainAccounts }, "recover");
    for (const target of write) {
      const { asset } = target;
      const [recoveryCredential, nextCredential] = await Promise.all([
        deriveCardCredential(recoveryPassword, target.profile, target.credentialSalt, "recovery"),
        deriveCardCredential(nextPassword, target.profile, target.credentialSalt),
      ]);
      if (asset === "ipi") account = await window.ipiDesktop.recoverCardPassword(recoveryCredential, nextCredential, target.credentialSalt);
      else chainAccounts[asset] = await window.ipiDesktop.recoverChainPassword(asset, recoveryCredential, nextCredential, target.credentialSalt);
    }
    securityToast = "Card access recovered; all addresses and private keys are unchanged";
    await refreshAccount();
    renderView("security");
  } catch (cause) {
    const message = friendlyError(cause, "Error: Recovery failed");
    await refreshAccount();
    renderView("security");
    const currentError = document.querySelector("#security-error");
    if (currentError) currentError.textContent = message;
  }
}

async function lockSecurityTarget(): Promise<void> {
  account = await window.ipiDesktop.lockCard();
  renderView("security");
}

// Keep signing authority tied to the exact form and values shown for review.
function bindSendForm(form: HTMLFormElement, display: (review?: SendReview) => void): void {
  const recipientInput = form.querySelector<HTMLInputElement>("#send-recipient")!;
  const amountInput = form.querySelector<HTMLInputElement>("#send-amount")!;
  const submit = form.querySelector<HTMLButtonElement>("#send-submit")!;
  const error = form.querySelector<HTMLElement>("#send-error")!;
  const inlinePassword = form.querySelector<HTMLInputElement>("#inline-unlock input");
  const defaultLabel = submit.textContent;
  let pending: { fingerprint: string; reviewId: string; expiresAt: string } | null = null;
  let revision = 0;
  function resetReview(): void {
    revision++;
    if (inlinePassword) {
      inlinePassword.value = "";
      inlinePassword.parentElement!.hidden = inlinePassword.disabled = true;
      inlinePassword.required = false;
    }
    pending = null;
    display();
    submit.textContent = defaultLabel;
    error.textContent = "";
  }
  form.addEventListener("input", event => {
    if (event.target === amountInput || event.target === recipientInput) resetReview();
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (submit.disabled || !form.isConnected) return;
    const recipient = recipientInput.value.trim();
    const amount = amountInput.value.trim();
    const fingerprint = JSON.stringify([IPI_CHAIN_ID, recipient, amount]);
    const currentRevision = revision;
    submit.disabled = true;
    recipientInput.readOnly = amountInput.readOnly = true;
    error.textContent = "";
    try {
      if (!pending || pending.fingerprint !== fingerprint || !reviewIsCurrent(pending.expiresAt)) {
        pending = null;
        submit.textContent = "Preparing review…";
        const review = await window.ipiDesktop.reviewSend(recipient, amount);
        if (!form.isConnected || revision !== currentRevision) return;
        if (review.chainId !== IPI_CHAIN_ID) throw new Error(`The transfer must use ${IPI_NETWORK_NAME}.`);
        pending = { fingerprint, reviewId: review.reviewId, expiresAt: review.expiresAt };
        display(review);
        if (review.hasPendingMatch) {
          error.textContent = "An unconfirmed transfer has the same amount and recipient. Check its status before sending another.";
        }
        if (!account.unlocked && inlinePassword) {
          inlinePassword.parentElement!.hidden = inlinePassword.disabled = false;
          inlinePassword.required = true;
        }
        submit.textContent = !account.unlocked ? "Unlock and sign this transfer"
          : review.hasPendingMatch ? "Sign another transfer" : "Sign with card and broadcast";
        return;
      }

      if (!account.unlocked) {
        if (!inlinePassword) throw new Error("Unlock the IPI Card in Security before signing");
        const password = inlinePassword.value;
        inlinePassword.value = "";
        const profile = account;
        const credential = await deriveCardCredential(password, profile.profile, profile.credentialSalt);
        if (!form.isConnected || revision !== currentRevision) return;
        const unlocked = await window.ipiDesktop.unlockCard(credential, profile.credentialSalt);
        if (!form.isConnected || revision !== currentRevision) return;
        if (!unlocked.unlocked || unlocked.address !== profile.address) throw new Error("Signing card changed");
        account = unlocked;
      }
      const { reviewId } = pending;
      pending = null;
      submit.textContent = "Broadcasting and waiting…";
      account = { ...account, unlocked: false };
      const transfer = await window.ipiDesktop.executeSend(reviewId);
      if (account.address !== transfer.sender) return;
      if (form.isConnected) renderView("send-card", transfer);
      else void cardView?.showTransfers(transfer.sender, () => void refreshBalance(true));
      void refreshBalance(true);
    } catch (cause) {
      if (!form.isConnected) return;
      resetReview();
      error.textContent = friendlyError(cause, "Could not complete the transfer");
      if (!account.unlocked && account.address) void cardView?.showTransfers(account.address, () => void refreshBalance(true));
      if (!account.unlocked && !form.closest(".send-locked")) {
        submit.textContent = "Open Security";
        submit.type = "button";
        submit.addEventListener("click", () => renderView("security"));
        recipientInput.disabled = amountInput.disabled = true;
      }
    } finally {
      submit.disabled = false;
      recipientInput.readOnly = amountInput.readOnly = false;
    }
  });
}

function reviewIsCurrent(expiresAt: string): boolean {
  return Date.parse(expiresAt) - Date.now() > REVIEW_EXECUTION_MARGIN_MS;
}

async function copyAddressWithFeedback(address: string, button: HTMLButtonElement): Promise<void> {
  const label = button.querySelector("span") ?? button;
  const originalLabel = label.textContent;
  button.disabled = true;
  try {
    await window.ipiDesktop.copyAddress(address);
    label.textContent = "Copied";
  } catch {
    label.textContent = "Copy failed";
  }
  window.setTimeout(() => {
    if (!button.isConnected) return;
    label.textContent = originalLabel;
    button.disabled = false;
  }, 1_500);
}

const initializationDialog = document.querySelector<HTMLDialogElement>("#account-dialog")!;
const recoveryConfirmation = document.querySelector<HTMLInputElement>("#original-recovery")!;
let reviewedInitialization: WalletStatus | null = null;
let initializing = false;

initializationDialog.addEventListener("cancel", (event) => {
  if (initializing) event.preventDefault();
});
initializationDialog.addEventListener("close", () => {
  reviewedInitialization = null;
  document.querySelector<HTMLFormElement>("#account-form")!.reset();
});

function openAccountDialog(): void {
  if (initializing || initializationDialog.open) return;
  const productionProfiles = (["ipi", "ethereum", "bitcoin"] as AssetSelector[]).map((asset) => assetDetails(asset));
  if (!account.cardConnected || productionProfiles.some((profile) => !profile.installed)) return;
  if (productionProfiles.every((profile) => profile.initialized)) {
    void refreshAccount().then(() => renderView("hardware"));
    return;
  }
  const remaining = productionProfiles.filter((profile) => !profile.initialized).length;
  const resuming = remaining < productionProfiles.length;
  reviewedInitialization = { account, chains: { ...chainAccounts } };
  document.querySelector<HTMLElement>("#resume-confirmation")!.hidden = !resuming;
  recoveryConfirmation.required = resuming;
  recoveryConfirmation.checked = false;
  document.querySelector("#dialog-error")!.textContent = "";
  document.querySelector("#dialog-title")!.textContent = resuming ? "Resume initialization" : "Initialize IPI Card";
  document.querySelector("#dialog-copy")!.textContent = resuming
    ? "Enter the current Card Password. A wrong entry costs one attempt on the failing profile. Wallet v3 cannot check the original Recovery Password without resetting access. Reuse it exactly or the new profiles will have a different Recovery Password."
    : "Choose one Card Password and one Recovery Password for IPI, ETH and BTC. The card generates an independent key pair for each profile.";
  const submit = document.querySelector<HTMLButtonElement>("#dialog-submit")!;
  submit.disabled = false;
  submit.textContent = `${resuming ? "Verify and create" : "Create"} ${remaining} ${remaining === 1 ? "address" : "addresses"}`;
  initializationDialog.showModal();
}

function currentView(): ViewName {
  return document.querySelector<HTMLElement>(".nav-item.active")?.dataset.view as ViewName || "overview";
}

async function refreshAccount(): Promise<void> {
  const revision = cardRevision;
  const wallet = await window.ipiDesktop.getWalletStatus();
  if (revision !== cardRevision) return;
  const changed = account.address !== wallet.account.address || account.credentialSalt !== wallet.account.credentialSalt
    || (["ethereum", "bitcoin"] as const).some(chain => chainAccounts[chain].address !== wallet.chains[chain].address);
  if (changed) {
    balanceAmount = null;
    balanceStale = false;
    balanceRequest = null;
    chainBalances.ethereum = chainBalances.bitcoin = null;
    chainBalanceRequest = null;
  }
  account = wallet.account;
  chainAccounts = wallet.chains;
  const cardStatus = document.querySelector<HTMLElement>("#card-status")!;
  const ready = [account.exists, chainAccounts.ethereum.initialized, chainAccounts.bitcoin.initialized].filter(Boolean).length;
  cardStatus.dataset.connected = String(account.cardConnected);
  cardStatus.textContent = account.cardConnected
    ? `Card connected · ${ready}/3 keys`
    : account.exists ? "View only · Insert card to sign" : "No card connected";
  document.querySelector<HTMLButtonElement>("#logout")!.hidden = !account.exists;
  // Publish the new addresses together, before any balance endpoint can reply.
  if (checkingCard || changed || !viewRoot.hasChildNodes()) {
    checkingCard = false;
    renderView(currentView());
  }
  if (!shared) await Promise.all([refreshBalance(), refreshChainBalances()]);
}

function adjustBalanceSize(element: Element): void {
  element.classList.toggle("precise", (element.textContent?.length ?? 0) > 14);
}

function balanceCaption(): string {
  if (balanceAmount === null) return "Balance unavailable";
  return balanceStale ? "Last known balance · Refresh unavailable" : "Personal card balance";
}

async function refreshBalance(force = false): Promise<void> {
  if (checkingCard || !account.exists || !account.address || (balanceRequest && !force)) return;
  const request = Symbol();
  balanceRequest = request;
  const expectedAddress = account.address;
  try {
    const balance = await window.ipiDesktop.getBalance(expectedAddress);
    if (request !== balanceRequest || account.address !== expectedAddress || balance.address !== expectedAddress) return;
    balanceAmount = balance.amount;
    balanceStale = false;
  } catch {
    // The receipt is independent of the balance endpoint.
    if (request !== balanceRequest || account.address !== expectedAddress) return;
    balanceStale = true;
  } finally {
    if (balanceRequest === request) balanceRequest = null;
  }
  const formatted = balanceAmount === null ? "— IPI" : formatIpi(balanceAmount);
  const total = selectedAsset === "ipi" ? document.querySelector("#wallet-balance") : null;
  const caption = selectedAsset === "ipi" ? document.querySelector("#wallet-balance-caption") : null;
  const asset = document.querySelector("#asset-balance-ipi");
  if (total) { total.textContent = formatted; adjustBalanceSize(total); }
  if (caption) caption.textContent = balanceCaption();
  if (asset) asset.textContent = formatted;
}

async function refreshChainBalances(): Promise<void> {
  if (checkingCard || chainBalanceRequest) return;
  const request = Symbol();
  chainBalanceRequest = request;
  try {
    await Promise.allSettled((["ethereum", "bitcoin"] as const).map(async chain => {
      const current = chainAccounts[chain];
      if (!current.initialized || !current.address) return;
      const result = await window.ipiDesktop.getChainBalance(chain, current.address);
      if (request !== chainBalanceRequest || result.chain !== chain || chainAccounts[chain].address !== current.address ||
          result.address.toLowerCase() !== current.address.toLowerCase()) return;
      const formatted = formatNative(chain, result.amount);
      chainBalances[chain] = result.amount;
      const row = document.querySelector(`#asset-balance-${chain}`);
      if (row) row.textContent = formatted;
      if (selectedAsset === chain) {
        const total = document.querySelector("#wallet-balance");
        if (total) { total.textContent = formatted; adjustBalanceSize(total); }
      }
    }));
  } finally {
    if (chainBalanceRequest === request) chainBalanceRequest = null;
  }
}

async function recoverCardConnection(): Promise<void> {
  if (checkingCard || cardRecoveryInProgress || account.cardConnected || document.visibilityState !== "visible") return;
  cardRecoveryInProgress = true;
  try {
    await refreshAccount();
    if (!account.cardConnected) return;
    const activeView = currentView();
    renderView(activeView);
  } finally {
    cardRecoveryInProgress = false;
  }
}

async function submitAccountForm(event: SubmitEvent): Promise<void> {
  event.preventDefault();
  if (initializing || !reviewedInitialization) return;
  const submit = document.querySelector<HTMLButtonElement>("#dialog-submit")!;
  const close = document.querySelector<HTMLButtonElement>("#dialog-close")!;
  const error = document.querySelector("#dialog-error")!;
  initializing = true;
  close.disabled = true;
  submit.disabled = true;
  error.textContent = "";
  try {
    const passwordInput = document.querySelector<HTMLInputElement>("#initialize-password")!;
    const repeatInput = document.querySelector<HTMLInputElement>("#initialize-password-repeat")!;
    const recoveryInput = document.querySelector<HTMLInputElement>("#initialize-recovery-password")!;
    const recoveryRepeatInput = document.querySelector<HTMLInputElement>("#initialize-recovery-password-repeat")!;
    const password = passwordInput.value; const repeated = repeatInput.value;
    const recoveryPassword = recoveryInput.value; const repeatedRecovery = recoveryRepeatInput.value;
    passwordInput.value = ""; repeatInput.value = ""; recoveryInput.value = ""; recoveryRepeatInput.value = "";
    if (password !== repeated) throw new Error("Passwords do not match");
    if (recoveryPassword !== repeatedRecovery) throw new Error("Recovery Passwords do not match");
    const reviewed = reviewedInitialization;
    reviewedInitialization = null;
    await initializeProfiles(window.ipiDesktop, reviewed, password, recoveryPassword, recoveryConfirmation.checked);
    selectedAsset = "ipi";
    initializationDialog.close();
  } catch (cause) {
    const message = friendlyError(cause, "Error: Card initialization stopped");
    error.textContent = reviewedInitialization ? message : `${message}. Close this dialog and review the card before retrying.`;
    recoveryConfirmation.checked = false;
  } finally {
    if (!reviewedInitialization) {
      await refreshAccount().catch(() => undefined);
      renderView(currentView());
    }
    initializing = false;
    close.disabled = false;
    submit.disabled = !reviewedInitialization;
  }
}

async function refreshNetwork(): Promise<void> {
  if (shared) return;
  const refresh = document.querySelector<HTMLButtonElement>("#refresh")!;
  refresh.classList.add("spinning");
  try {
    const status = await window.ipiDesktop.getNetworkStatus();
    lastNetwork = status;
    const online = status.cosmos.online;
    const label = document.querySelector<HTMLElement>("#network-label")!;
    label.textContent = online ? "Network operational" : "Network unavailable";
    label.title = status.cosmos.error ?? "";
    document.querySelector("#network-dot")!.classList.toggle("offline", !online);
    const cosmos = document.querySelector("#cosmos-height");
    if (cosmos) cosmos.textContent = formatHeight(status.cosmos.height);
  } catch {
    lastNetwork = null;
    document.querySelectorAll("#cosmos-height").forEach(row => row.textContent = "Unavailable");
    const label = document.querySelector<HTMLElement>("#network-label")!;
    label.textContent = "Network unavailable";
    label.title = "";
    document.querySelector("#network-dot")!.classList.add("offline");
  } finally {
    refresh.classList.remove("spinning");
  }
}

document.querySelector("#refresh")!.addEventListener("click", () => {
  if (shared) {
    document.querySelector<HTMLElement>(".shared-wallet")?.dispatchEvent(new Event("shared-refresh"));
    return;
  }
  document.querySelector<HTMLButtonElement>(".nfts [data-refresh]")?.click();
  void refreshNetwork();
});
document.querySelector("#logout")!.addEventListener("click", () => void window.ipiDesktop.logout());
document.querySelector("#dialog-close")!.addEventListener("click", () => initializationDialog.close());
const toggleTheme = document.querySelector<HTMLButtonElement>("#theme-toggle")!;
function updateThemeLabel() {
  document.documentElement.classList.toggle("dark", theme === "dark");
  toggleTheme.title = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  toggleTheme.setAttribute("aria-label", toggleTheme.title);
}
updateThemeLabel();
toggleTheme.addEventListener("click", () => {
  theme = theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = theme;
  updateThemeLabel();
  localStorage.setItem("ipi-wallet-theme", theme);
});
document.querySelector<HTMLFormElement>("#account-form")!.addEventListener("submit", (event) => void submitAccountForm(event as SubmitEvent));
let cardRefreshTimer: number | undefined;
window.ipiDesktop.onCardChanged(monitorStopped => {
  // Without pcscd the watcher restarts repeatedly. Disconnected sessions
  // already poll for cards. Leave their navigation and search intact.
  if (monitorStopped && (!account.cardConnected || checkingCard)) return;
  const revision = ++cardRevision;
  checkingCard = true;
  balanceRequest = chainBalanceRequest = null;
  clearView();
  viewRoot.textContent = "Checking card…";
  const indicator = document.querySelector<HTMLElement>("#card-status")!;
  indicator.dataset.connected = "false";
  indicator.textContent = "Checking card";
  if (initializationDialog.open && !initializing) initializationDialog.close();
  window.clearTimeout(cardRefreshTimer);
  async function checkCard() {
    try {
      await refreshAccount();
    } catch {
      if (revision !== cardRevision || !checkingCard) return;
      indicator.textContent = "Card unavailable";
      viewRoot.textContent = "Unable to check the card. Retrying…";
      cardRefreshTimer = window.setTimeout(checkCard, CARD_RECOVERY_INTERVAL_MS);
      return;
    }
    if (revision !== cardRevision) return;
    void refreshNetwork();
  }
  cardRefreshTimer = window.setTimeout(checkCard, 500);
});
window.addEventListener("blur", () => {
  for (const input of document.querySelectorAll<HTMLInputElement>('.authorize-payment input[type="password"], #inline-unlock input, #contacts-view input[type="password"], .shared-wallet input[type="password"]')) input.value = "";
});
window.ipiDesktop.cardContacts?.onLocked(() => {
  if (checkingCard || currentView() !== "contacts" || !document.querySelector('#contacts-view[data-storage="card"]')) return;
  const writing = document.querySelector('#edit-contact[aria-busy="true"]');
  renderView("contacts");
  if (writing) {
    const warning = document.createElement("p");
    warning.className = "book-warning";
    warning.setAttribute("role", "alert");
    warning.textContent = "Contacts locked during a change. Unlock and check the card before trying again.";
    document.querySelector("#contacts-view")?.prepend(warning);
  }
});
window.ipiDesktop.onSecurityLocked(() => {
  account = { ...account, unlocked: false };
  const activeView = currentView();
  if (activeView === "security") cardView?.locked();
  if (shared) {
    document.querySelector<HTMLElement>(".shared-wallet")?.dispatchEvent(new Event("shared-lock"));
    return;
  }
  if (activeView === "send-card" || (activeView === "overview" && document.querySelector("#mainnet"))) renderView(activeView);
});
await refreshAccount();
void refreshNetwork();
function refreshShared() {
  if (document.visibilityState === "visible") document.querySelector(".shared-wallet")?.dispatchEvent(new Event("shared-sync"));
}
if (shared) window.setInterval(refreshShared, 30_000);
else window.setInterval(() => {
  if (document.visibilityState === "visible") {
    void refreshBalance();
    void refreshChainBalances();
  }
}, BALANCE_REFRESH_INTERVAL_MS);
window.setInterval(() => {
  void recoverCardConnection();
}, CARD_RECOVERY_INTERVAL_MS);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (shared) {
    if (!account.cardConnected) void recoverCardConnection();
    refreshShared();
    return;
  }
  if (account.cardConnected) {
    void refreshBalance();
    void refreshChainBalances();
  }
  else void recoverCardConnection();
});
