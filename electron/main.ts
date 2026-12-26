import { app, BrowserWindow, clipboard, ipcMain, powerMonitor, protocol, safeStorage, session, shell, type IpcMainInvokeEvent } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { Any } from "cosmjs-types/google/protobuf/any";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { MsgExecuteContract, MsgInstantiateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { AuthInfo, Fee, ModeInfo, SignDoc, SignerInfo, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { financeHeight, verifyFinanceNode } from "./finance-node.js";
import { CARD_VAULT, CHAIN, CHECKOUT_AVAILABLE, ENDPOINTS, PAYMENT_RELAY } from "./config.js";
import { verifiedRelaySlot, verifyContractInfo } from "./contract-info.js";
import { validateBitcoinMainnetAddress, validateIpiAddress } from "./addresses.js";
import { CardContactStore, type ContactsAction } from "./card-contacts.js";
import { AddressBook } from "./contacts.js";
import { incomingPayments, parseIncoming } from "./incoming.js";
import { MainnetTransfers, type MainnetIdentity, type MainnetResult } from "./mainnet.js";
import { checkoutMessage, decodeCheckout, verifyCheckout } from "./checkout.js";
import { expirePayments, PaymentRecovery } from "./payment-recovery.js";
import { Settlements } from "./settlement.js";
import type { CheckoutRequest } from "./checkout-types.js";
import type { CheckoutReview } from "./wallet-types.js";
import { TOKEN_PRESETS } from "./erc20.js";
import { evmBalance, evmTarget, sameTarget, transferCurrency } from "./evm-assets.js";
import { supportsTransfers } from "./evm-fees.js";
import { EVM_NETWORKS } from "./evm-networks.js";
import type { AssetCatalog } from "./evm-types.js";
import type { PaymentTarget } from "./mainnet-types.js";
import { isNative, nativeAddress, samePaymentTarget } from "./native-assets.js";
import { NATIVE_COINS, nativeCoin, nativeTarget, type NativeAddresses, type NativeCoin } from "./native-coins.js";
import { utxoBroadcastReady } from "./native-utxo.js";
import { solanaTokens } from "./solana-tokens.js";
import { address, readSharedProfile } from "./shared-network.js";
import { SharedWallet } from "./shared-wallet.js";
import { discoverWallets } from "./shared-discovery.js";
import { financeDigital, nftPage, readNftDeployment } from "./nft-inventory.js";
import { WATCH_NETWORKS, watchAddress, watchBalance } from "./watch-networks.js";
import { checkedRpc, quantity } from "./evm-rpc.js";
import { fetchJson } from "./network.js";
import { coversVaultFee, queryVaultFeeGrant, requireInvitationGrant } from "./vault-feegrant.js";
import { verifyRelayPaymentEvents } from "./relay-events.js";
import { assertUnsignedDecimal, CredentialSession, displayAmountToUint128, hardenedPythonEnvironment, validateCredential, validateReviewId, withCredentialHex } from "./security.js";
import { broadcastAndConfirm, CardTransfers } from "./transactions.js";
import { walletAsset, walletEntry } from "./wallet-protocol.js";
import { PublicWalletSession, type SessionChainStatus } from "./wallet-session.js";

const currentDir = fileURLToPath(new URL(".", import.meta.url));
const isDevelopment = !app.isPackaged && process.env.NODE_ENV !== "production";
const appIconPath = app.isPackaged
  ? join(process.resourcesPath, "ipi-wallet.png")
  : join(currentDir, "../icon.png");
const pythonExecutable = app.isPackaged ? "/usr/bin/python3" : (process.env.IPI_WALLET_PYTHON ?? "python3");
const hasSingleInstanceLock = app.requestSingleInstanceLock();
app.enableSandbox();
if (app.isPackaged) {
  protocol.registerSchemesAsPrivileged([{
    scheme: "ipi-wallet", privileges: { standard: true, secure: true },
  }]);
}
if (!hasSingleInstanceLock) app.quit();

const ALLOWED_EXTERNAL_HOSTS = new Set([
  "wallet.ipi.io",
  "scan.ipi.io",
]);

const sharedPath = process.env.IPI_WALLET_SHARED_DEPLOYMENT;
let sharedWallet: SharedWallet | undefined;
let sendInProgress = false;
let cardWatcher: ChildProcessWithoutNullStreams | null = null;
let cardWatcherRestartTimer: NodeJS.Timeout | null = null;
let applicationQuitting = false;
let activeCardReader: string | null = null;
let activeCardHasIpiApplet = false;
let unlockSession: CredentialSession | null = null;
// Clearing an IPI credential must also cancel any pending replacement,
// without invalidating the payment review that prompted an unlock.
let unlockGeneration = 0;
let cardBridgeQueue: Promise<void> = Promise.resolve();
let cardOperationActive = false;
let ignoreCardEventsUntil = 0;
let removalConfirmationTimer: NodeJS.Timeout | null = null;
let mainWindow: BrowserWindow | null = null;
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const cardBridgePath = app.isPackaged
  ? join(process.resourcesPath, "card_bridge.py")
  : join(currentDir, "card_bridge.py");
const REVIEW_TTL_MS = 300_000;

type CardSecurity = { supported: boolean; state: string; triesRemaining: number | null; retryLimit: number | null; recoverySupported: boolean; recoveryTriesRemaining: number | null; recoveryRetryLimit: number | null };
type CardBridgeStatus = { connected: boolean; initialized: boolean; publicKey: string | null; reader: string; profile: string; credentialSalt: string | null; authCounter: number | null; security: CardSecurity };
type ChainSelector = "ethereum" | "bitcoin";
type CardBridgeAction = ContactsAction | "presence" | "status" | "initialize" | "verify" | "change-password" | "recover" | "sign" | "status-profile" | "initialize-profile" | "verify-profile" | "change-password-profile" | "recover-profile" | "sign-profile";
type CardPresence = { connected: true; reader: string; atr: string };
type SendReview = { reviewId: string; expiresAt: string; sender: string; recipient: string; amount: string; fee: string; balance: string; chainId: string; hasPendingMatch: boolean };
type PendingReview = { review: SendReview; signDoc: SignDoc; publicKey: string; credentialSalt: string | null; expiresAt: number };
type VaultMember = { address: string };
type VaultInvitation = { address: string };
type VaultStatus = {
  contractAddress: string;
  codeId: string;
  balance: string;
  memberCount: number;
  currentMember: VaultMember | null;
  currentInvitation: VaultInvitation | null;
  members: VaultMember[];
  invitations: VaultInvitation[];
};
type PaymentRelay = { address: string; vault: string; slot: number; codeId: string };
type VaultAction = "create" | "invite" | "accept" | "cancel" | "remove" | "setup-relays" | "relay-transfer";
type VaultReview = {
  reviewId: string;
  expiresAt: string;
  action: VaultAction;
  signer: string;
  contractAddress: string | null;
  target: string | null;
  amount: string | null;
  fee: string;
  feeGranter: string | null;
  controllerBalance: string;
  vaultBalance: string | null;
  chainId: string;
  codeId: string;
  relayCodeId?: string;
  route?: string[];
  paymentId?: string;
};
type PendingVaultReview = { review: VaultReview; routeSlots?: number[]; signDoc: SignDoc; publicKey: string; credentialSalt: string | null; expiresAt: number };
const pendingReviews = new Map<string, PendingReview>();
const pendingVaultReviews = new Map<string, PendingVaultReview>();
const publicWalletSession = new PublicWalletSession();
const cardContacts = new CardContactStore(
  cardBridge,
  owner => {
    ownerAddress(owner);
    const account = publicWalletSession.account();
    if (!account?.publicKey || account.profile !== "secure-v3") throw new Error("Connect an initialized IPI Card v3");
    return bytesToHex(secp256k1.Point.fromBytes(Buffer.from(account.publicKey, "hex")).toBytes(false));
  },
  (key, credential, salt) => verifyProfile("ipi", credential, salt, key),
  () => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) mainWindow.webContents.send("card-contacts:locked");
  },
);
let cardTransfers = new CardTransfers();
const mainnetEnabled = process.env.IPI_WALLET_MAINNET_SEND === "1";
const multichainEnabled = process.env.IPI_WALLET_MULTICHAIN_SEND === "1";
const cosmosEnabled = process.env.IPI_WALLET_COSMOS_SEND === "1";
const nativeEnabled = process.env.IPI_WALLET_NATIVE_SEND === "1";
const mainnetTransfers = new MainnetTransfers();
const mainnetHistory: MainnetResult[] = [];
let authorizationGeneration = 0;
let settlements = new Settlements();
let pendingCheckout: { review: CheckoutReview; publicKey: string; salt: string; signDoc: SignDoc } | null = null;

let recovery: PaymentRecovery | null = null;
let expiryTimer: NodeJS.Timeout | undefined;

function sweepRecovery(): void {
  clearTimeout(expiryTimer);
  if (applicationQuitting) return;
  let delay = 60_000;
  try { delay = Math.max(1, expirePayments(app.getPath("userData")) - Date.now()); }
  catch { /* Retry on the next sweep. Unreadable profiles block new submissions. */ }
  expiryTimer = setTimeout(sweepRecovery, delay);
  expiryTimer.unref();
}

function openPayments(address: string): void {
  if (recovery) return;
  const store = new PaymentRecovery(app.getPath("userData"), address, safeStorage);
  const saved = store.open();
  recovery = store;

  function checkpoint(data: Parameters<PaymentRecovery["save"]>[0], beforePost: boolean): void {
    if (recovery !== store || applicationQuitting) throw new Error("The wallet session changed");
    try { store.save(data); } catch {
      // Fail closed before POST. After a response, keep reporting the actual
      // outcome. A failed cleanup blocks new sends until the file is repaired.
      if (beforePost) throw new Error("Payment recovery could not be saved. Nothing was sent. Check the desktop keyring.");
    }
  }

  cardTransfers = new CardTransfers(saved.transfers, (transfers, beforePost) =>
    checkpoint({ transfers, checkouts: settlements.pending() }, beforePost));
  settlements = new Settlements(saved.checkouts, (checkouts, beforePost) =>
    checkpoint({ transfers: cardTransfers.pending(), checkouts }, beforePost));
}

function resetCardSession(): void {
  clearAllUnlocks();
  mainnetTransfers.reset();
  mainnetHistory.length = 0;
  recovery = null;
  settlements.reset();
  settlements = new Settlements();
  cardTransfers.reset();
  cardTransfers = new CardTransfers();
}

function requireCurrentSession(session: CardTransfers): void {
  if (session !== cardTransfers || applicationQuitting) throw new Error("The wallet session changed");
}

function bytesToHex(value: Uint8Array): string {
  return Buffer.from(value).toString("hex");
}

function validateChainSelector(raw: unknown): ChainSelector {
  if (raw !== "ethereum" && raw !== "bitcoin") throw new Error("Unsupported card profile");
  return raw;
}

function clearUnlockCredential(): number {
  unlockSession?.destroy();
  unlockSession = null;
  return ++unlockGeneration;
}

function clearAllUnlocks(): void {
  cardContacts.lock(true);
  authorizationGeneration++;
  pendingCheckout = null;
  mainnetTransfers.invalidateReview();
  const wasUnlocked = unlockSession !== null;
  clearUnlockCredential();
  pendingReviews.clear();
  pendingVaultReviews.clear();
  sharedWallet?.lock();
  if (wasUnlocked && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("security:locked");
  }
}

async function completeUnlock(
  generation: number, credential: Buffer, card: CardBridgeStatus, operation: "unlock" | "initialization" | "password change",
) {
  const account = await accountSummary();
  const expectedKey = card.publicKey && bytesToHex(secp256k1.Point.fromBytes(Buffer.from(card.publicKey, "hex")).toBytes(true));
  if (!account.cardConnected || !account.publicKey || account.publicKey !== expectedKey ||
      account.reader !== card.reader || account.profile !== card.profile || account.credentialSalt !== card.credentialSalt) {
    if (operation === "unlock") throw new Error("Card changed during unlock");
    throw new Error(`Card ${operation} completed, but the card changed. Check the original card before continuing.`);
  }
  if (generation !== unlockGeneration) {
    if (operation === "unlock") throw new Error("Unlock cancelled. Review the card again.");
    // The card already committed this write. A lock only cancels the session.
    return account;
  }
  unlockSession = new CredentialSession(credential, account.publicKey);
  return { ...account, unlocked: true };
}

function addressFromPublicKey(publicKey: Uint8Array): string {
  const point = secp256k1.Point.fromBytes(publicKey);
  const uncompressed = point.toBytes(false);
  const addressBytes = keccak_256(uncompressed.slice(1)).slice(-20);
  return bech32.encode("ipi", bech32.toWords(addressBytes));
}

function ethereumAddressFromPublicKey(publicKey: Uint8Array): string {
  const point = secp256k1.Point.fromBytes(publicKey);
  const lower = bytesToHex(keccak_256(point.toBytes(false).slice(1)).slice(-20));
  const checksum = bytesToHex(keccak_256(Buffer.from(lower, "ascii")));
  return `0x${Array.from(lower, (character, index) => (
    Number.parseInt(checksum[index], 16) >= 8 ? character.toUpperCase() : character
  )).join("")}`;
}

function bitcoinMainnetAddressFromPublicKey(publicKey: Uint8Array): string {
  const compressed = secp256k1.Point.fromBytes(publicKey).toBytes(true);
  const witnessProgram = ripemd160(sha256(compressed));
  return bech32.encode("bc", [0, ...bech32.toWords(witnessProgram)], 90);
}

async function runCardBridge(action: CardBridgeAction, ...arguments_: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExecutable, [cardBridgePath, action], {
      env: hardenedPythonEnvironment(app.isPackaged),
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let finished = false;
    // A full list contains 200 hex-encoded 208-byte envelopes plus JSON.
    const maxBuffer = action === "contacts-list" ? 128 * 1024 : 64 * 1024;
    const finish = (error?: Error, result?: unknown) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (error) reject(error); else resolve(result);
    };
    const append = (current: string, chunk: Buffer): string => {
      const next = current + chunk.toString("utf8");
      if (Buffer.byteLength(next) > maxBuffer) {
        child.kill();
        finish(new Error("Card bridge output exceeded the safety limit"));
      }
      return next;
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish(new Error("Card communication timed out"));
    }, action === "contacts-list" ? 90_000 : 15_000);
    child.stdout.on("data", (chunk: Buffer) => { stdout = append(stdout, chunk); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = append(stderr, chunk); });
    child.once("error", (error) => finish(error));
    child.once("close", (code) => {
      if (finished) return;
      if (code !== 0) {
        finish(new Error(stderr.trim() || `Card bridge exited with code ${code}`));
        return;
      }
      try { finish(undefined, JSON.parse(stdout)); }
      catch { finish(new Error("Card bridge returned malformed JSON")); }
    });
    child.stdin.once("error", (error) => finish(error));
    child.stdin.end(JSON.stringify(arguments_));
  });
}

function cardBridge(action: CardBridgeAction, ...arguments_: string[]): Promise<any> {
  const contactsEpoch = cardContacts.epoch;
  const execute = async () => {
    if (action.startsWith("contacts-") && action !== "contacts-info" && contactsEpoch !== cardContacts.epoch) {
      throw new Error("Card contacts locked");
    }
    cardOperationActive = true;
    try {
      return await runCardBridge(action, ...arguments_);
    } finally {
      cardOperationActive = false;
      // ACR1281U reports a brief remove/insert pair when a T=1 session is
      // closed. It is a reader reset, not a physical card removal.
      ignoreCardEventsUntil = Date.now() + 2_000;
    }
  };
  const operation = cardBridgeQueue.then(
    execute,
    execute,
  );
  cardBridgeQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function accountSummary() {
  try {
    const card = await cardBridge("status-profile", "ipi") as CardBridgeStatus;
    activeCardReader = card.reader;
    activeCardHasIpiApplet = true;
    if (!card.initialized || !card.publicKey) {
      if (publicWalletSession.clear()) resetCardSession();
      return { exists: false, installed: true, cardConnected: true, address: null, publicKey: null, reader: card.reader, profile: card.profile, credentialSalt: card.credentialSalt, security: card.security, unlocked: false };
    }
    const publicKey = secp256k1.Point.fromBytes(Buffer.from(card.publicKey, "hex")).toBytes(true);
    const keyHex = bytesToHex(publicKey);
    const connected = { exists: true, installed: true, cardConnected: true, address: addressFromPublicKey(publicKey), publicKey: keyHex, reader: card.reader, profile: card.profile, credentialSalt: card.credentialSalt, security: card.security, unlocked: unlockSession?.matches(keyHex) ?? false };
    if (publicWalletSession.rememberAccount(connected)) {
      resetCardSession();
      connected.unlocked = false;
    }
    openPayments(connected.address);
    return connected;
  } catch {
    clearUnlockCredential();
    cardContacts.lock(true);
    try {
      const presence = await cardBridge("presence") as CardPresence;
      activeCardReader = presence.reader;
      activeCardHasIpiApplet = false;
      if (publicWalletSession.clear()) resetCardSession();
      return { exists: false, installed: false, cardConnected: true, address: null, publicKey: null, reader: presence.reader, profile: "unprovisioned", credentialSalt: null, security: { supported: false, state: "applet-missing", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false };
    } catch {
      activeCardReader = null;
      activeCardHasIpiApplet = false;
      return publicWalletSession.account() ?? { exists: false, installed: false, cardConnected: false, address: null, publicKey: null, reader: "", profile: "none", credentialSalt: null, security: { supported: false, state: "disconnected", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false };
    }
  }
}

function unavailableChainSummary(chain: ChainSelector): SessionChainStatus {
  return {
    chain, installed: false, initialized: false, address: null, publicKey: null,
    reader: "", profile: "none", credentialSalt: null, authCounter: null,
    security: { supported: false, state: "unavailable", triesRemaining: null, retryLimit: null, recoverySupported: false, recoveryTriesRemaining: null, recoveryRetryLimit: null }, unlocked: false,
  };
}

async function chainAccountSummary(chain: ChainSelector, cardConnected = activeCardReader !== null) {
  if (!cardConnected) return publicWalletSession.chain(chain) ?? unavailableChainSummary(chain);
  try {
    const card = await cardBridge("status-profile", chain) as CardBridgeStatus;
    activeCardReader = card.reader;
    const publicKey = card.publicKey ? secp256k1.Point.fromBytes(Buffer.from(card.publicKey, "hex")).toBytes(true) : null;
    const address = publicKey
      ? chain === "ethereum" ? ethereumAddressFromPublicKey(publicKey) : bitcoinMainnetAddressFromPublicKey(publicKey)
      : null;
    const keyHex = publicKey ? bytesToHex(publicKey) : null;
    const connected = {
      chain, installed: true, initialized: card.initialized, address,
      publicKey: keyHex,
      reader: card.reader, profile: card.profile, credentialSalt: card.credentialSalt,
      authCounter: card.authCounter, security: card.security,
      unlocked: false,
    };
    publicWalletSession.rememberChain(connected);
    return connected;
  } catch {
    publicWalletSession.forgetChain(chain);
    return unavailableChainSummary(chain);
  }
}

async function walletSummary() {
  const account = await accountSummary();
  const ethereum = await chainAccountSummary("ethereum", account.cardConnected);
  const bitcoin = await chainAccountSummary("bitcoin", account.cardConnected);
  return { account, chains: { ethereum, bitcoin } };
}

function validateExpectedSalt(raw: unknown, card: CardBridgeStatus): string {
  const expected = raw === null ? "" : raw;
  if (typeof expected !== "string" || (expected !== "" && !/^[0-9a-f]{32}$/i.test(expected))) throw new Error("Expected card salt is malformed");
  if ((card.credentialSalt ?? "") !== expected.toLowerCase()) throw new Error("The card profile changed while deriving the password credential");
  return expected.toLowerCase();
}

function compactLowSSignature(derHex: string): Uint8Array {
  const signature = secp256k1.Signature.fromBytes(Buffer.from(derHex, "hex"), "der");
  const normalized = signature.hasHighS()
    ? new secp256k1.Signature(signature.r, SECP256K1_ORDER - signature.s)
    : signature;
  return normalized.toBytes("compact");
}

function validateCardAddress(raw: unknown, label = "Card"): string {
  const address = validateIpiAddress(raw, label);
  const decoded = bech32.decode(address as `${string}1${string}`, 90);
  if (bech32.fromWords(decoded.words).length !== 20) throw new Error(`${label} must be a card-derived IPI address`);
  return address;
}

function parseBaseAccount(payload: any, expected: string): { accountNumber: bigint; sequence: bigint } {
  let account = payload?.account;
  while (account && !("account_number" in account) && !("accountNumber" in account)) {
    account = account.base_account ?? account.baseAccount ?? account.base_vesting_account ?? account.baseVestingAccount;
  }
  if (account?.address !== expected) throw new Error("Unexpected signing account");
  const accountNumber = account?.account_number ?? account?.accountNumber;
  const sequence = account?.sequence;
  if (!/^\d+$/.test(String(accountNumber)) || !/^\d+$/.test(String(sequence))) throw new Error("Malformed account response");
  return { accountNumber: BigInt(accountNumber), sequence: BigInt(sequence) };
}

async function queryBalance(address: string): Promise<string> {
  const url = `${ENDPOINTS.rest}/cosmos/bank/v1beta1/balances/${encodeURIComponent(address)}/by_denom?denom=${CHAIN.baseDenom}`;
  const payload = await fetchJson(url) as Record<string, any>;
  if (payload?.balance === null) return "0";
  const amount = payload?.balance?.amount;
  if (payload?.balance?.denom !== CHAIN.baseDenom || typeof amount !== "string" || !/^(0|[1-9]\d{0,77})$/.test(amount)) {
    throw new Error("Malformed IPI balance response");
  }
  return amount;
}

function validateEthereumAddress(raw: unknown): string {
  if (typeof raw !== "string" || !/^0x[0-9a-f]{40}$/i.test(raw)) throw new Error("Invalid Ethereum address");
  return raw;
}

async function queryEthereumBalance(address: string): Promise<string> {
  const rpc = await checkedRpc({ chainId: 1, rpc: ENDPOINTS.ethereumMainnet });
  return quantity(await rpc("eth_getBalance", [address, "latest"])).toString();
}

async function queryBitcoinBalance(address: string): Promise<string> {
  const payload = await fetchJson(`${ENDPOINTS.bitcoinMainnet}/address/${encodeURIComponent(address)}`) as Record<string, any>;
  const confirmed = BigInt(assertUnsignedDecimal(payload?.chain_stats?.funded_txo_sum ?? "0", "Bitcoin funded balance"))
    - BigInt(assertUnsignedDecimal(payload?.chain_stats?.spent_txo_sum ?? "0", "Bitcoin spent balance"));
  const pending = BigInt(assertUnsignedDecimal(payload?.mempool_stats?.funded_txo_sum ?? "0", "Bitcoin mempool funded balance"))
    - BigInt(assertUnsignedDecimal(payload?.mempool_stats?.spent_txo_sum ?? "0", "Bitcoin mempool spent balance"));
  if (confirmed < 0n || confirmed + pending < 0n) throw new Error("Malformed Bitcoin balance response");
  return (confirmed + pending).toString();
}

async function queryAccount(address: string): Promise<{ accountNumber: bigint; sequence: bigint }> {
  try {
    const payload = await fetchJson(`${ENDPOINTS.rest}/cosmos/auth/v1beta1/accounts/${encodeURIComponent(address)}`);
    return parseBaseAccount(payload, address);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "HTTP 404") {
      throw new Error("No account found for this card on IPI R1 Finance");
    }
    throw cause;
  }
}

function encodeEthPubkey(key: Uint8Array): Uint8Array {
  if (key.length !== 33) throw new Error("Unexpected public-key length");
  return Uint8Array.from([0x0a, key.length, ...key]);
}

function makeMessagesSignDoc(messages: Any[], publicKey: Uint8Array, accountNumber: bigint, sequence: bigint, fee: string, gasLimit: bigint, feeGranter = "", chainId: string = CHAIN.cosmosChainId, timeoutHeight = 0n) {
  if (messages.length === 0 || messages.length > 16) throw new Error("Transaction message count is unsupported");
  const bodyBytes = TxBody.encode(TxBody.fromPartial({ messages, memo: "", timeoutHeight })).finish();
  const authInfoBytes = AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [SignerInfo.fromPartial({
      publicKey: Any.fromPartial({ typeUrl: CHAIN.publicKeyTypeUrl, value: encodeEthPubkey(publicKey) }),
      modeInfo: ModeInfo.fromPartial({ single: { mode: SignMode.SIGN_MODE_DIRECT } }), sequence,
    })],
    fee: Fee.fromPartial({ amount: [{ denom: CHAIN.baseDenom, amount: fee }], gasLimit, granter: feeGranter }),
  })).finish();
  return SignDoc.fromPartial({ bodyBytes, authInfoBytes, chainId, accountNumber });
}

function makeMessageSignDoc(message: Any, publicKey: Uint8Array, accountNumber: bigint, sequence: bigint, fee: string, gasLimit: bigint, feeGranter = "") {
  return makeMessagesSignDoc([message], publicKey, accountNumber, sequence, fee, gasLimit, feeGranter);
}

function makeSignDoc(fromAddress: string, toAddress: string, amount: string, publicKey: Uint8Array, accountNumber: bigint, sequence: bigint) {
  const message = MsgSend.fromPartial({ fromAddress, toAddress, amount: [{ denom: CHAIN.baseDenom, amount }] });
  return makeMessageSignDoc(
    Any.fromPartial({ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: MsgSend.encode(message).finish() }),
    publicKey,
    accountNumber,
    sequence,
    CHAIN.feeBase,
    CHAIN.gasLimit,
  );
}

function jsonBytes(value: unknown): Uint8Array {
  return Buffer.from(JSON.stringify(value), "utf8");
}

function makeVaultExecuteSignDoc(
  sender: string,
  contract: string,
  executeMessage: unknown,
  publicKey: Uint8Array,
  accountNumber: bigint,
  sequence: bigint,
  feeGranter: string | null,
) {
  const message = MsgExecuteContract.fromPartial({
    sender,
    contract,
    msg: jsonBytes(executeMessage),
    funds: [],
  });
  return makeMessageSignDoc(
    Any.fromPartial({ typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract", value: MsgExecuteContract.encode(message).finish() }),
    publicKey,
    accountNumber,
    sequence,
    CARD_VAULT.executeFeeBase,
    CARD_VAULT.executeGasLimit,
    feeGranter ?? "",
  );
}

function vaultExecuteAny(sender: string, contract: string, executeMessage: unknown, funds: Array<{ denom: string; amount: string }> = []): Any {
  const message = MsgExecuteContract.fromPartial({
    sender,
    contract,
    msg: jsonBytes(executeMessage),
    funds,
  });
  return Any.fromPartial({
    typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract",
    value: MsgExecuteContract.encode(message).finish(),
  });
}

function makeRelaySetupSignDoc(
  sender: string,
  vault: string,
  publicKey: Uint8Array,
  accountNumber: bigint,
  sequence: bigint,
) {
  if (!PAYMENT_RELAY.codeId) throw new Error("IPI Payment Relay code ID is not configured");
  const messages = Array.from({ length: PAYMENT_RELAY.count }, (_, slot) => {
    const message = MsgInstantiateContract.fromPartial({
      sender,
      admin: "",
      codeId: BigInt(PAYMENT_RELAY.codeId!),
      label: `IPI Payment Relay ${slot + 1}/${PAYMENT_RELAY.count}`,
      msg: jsonBytes({ vault, slot }),
      funds: [],
    });
    return Any.fromPartial({
      typeUrl: "/cosmwasm.wasm.v1.MsgInstantiateContract",
      value: MsgInstantiateContract.encode(message).finish(),
    });
  });
  return makeMessagesSignDoc(
    messages,
    publicKey,
    accountNumber,
    sequence,
    PAYMENT_RELAY.setupFeeBase,
    PAYMENT_RELAY.setupGasLimit,
  );
}

function makeRelayPaymentSignDoc(
  sender: string,
  vault: string,
  route: string[],
  recipient: string,
  amount: string,
  paymentId: string,
  publicKey: Uint8Array,
  accountNumber: bigint,
  sequence: bigint,
  feeGranter: string | null,
) {
  if (route.length !== PAYMENT_RELAY.count) throw new Error("Exactly five payment relays are required");
  const messages = [
    vaultExecuteAny(sender, vault, { transfer: { recipient: sender, amount } }),
    vaultExecuteAny(
      sender,
      route[0],
      {
        forward: {
          controller: sender,
          route: route.slice(1),
          recipient,
          payment_id: paymentId,
        },
      },
      [{ denom: CHAIN.baseDenom, amount }],
    ),
  ];
  return makeMessagesSignDoc(
    messages,
    publicKey,
    accountNumber,
    sequence,
    PAYMENT_RELAY.paymentFeeBase,
    PAYMENT_RELAY.paymentGasLimit,
    feeGranter ?? "",
  );
}

function makeVaultInstantiateSignDoc(
  sender: string,
  publicKey: Uint8Array,
  accountNumber: bigint,
  sequence: bigint,
) {
  if (!CARD_VAULT.codeId) throw new Error("IPI Card Vault code ID is not configured");
  const message = MsgInstantiateContract.fromPartial({
    sender,
    admin: "",
    codeId: BigInt(CARD_VAULT.codeId),
    label: "IPI Card Vault",
    msg: jsonBytes({}),
    funds: [],
  });
  return makeMessageSignDoc(
    Any.fromPartial({ typeUrl: "/cosmwasm.wasm.v1.MsgInstantiateContract", value: MsgInstantiateContract.encode(message).finish() }),
    publicKey,
    accountNumber,
    sequence,
    CARD_VAULT.instantiateFeeBase,
    CARD_VAULT.instantiateGasLimit,
  );
}

function decodeSmartData(payload: unknown): Record<string, any> {
  const data = (payload as Record<string, unknown>)?.data;
  if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, any>;
  if (typeof data !== "string") throw new Error("Vault query returned malformed data");
  try {
    const decoded = JSON.parse(Buffer.from(data, "base64").toString("utf8"));
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) throw new Error("invalid");
    return decoded;
  } catch {
    throw new Error("Vault query returned malformed data");
  }
}

async function queryVaultSmart(contractAddress: string, message: unknown): Promise<Record<string, any>> {
  const queryData = Buffer.from(JSON.stringify(message), "utf8").toString("base64");
  const payload = await fetchJson(`${ENDPOINTS.rest}/cosmwasm/wasm/v1/contract/${encodeURIComponent(contractAddress)}/smart/${encodeURIComponent(queryData)}`);
  return decodeSmartData(payload);
}

async function verifyPaymentRelay(rawAddress: unknown, expectedVault?: string): Promise<PaymentRelay> {
  if (!PAYMENT_RELAY.codeId) throw new Error("IPI Payment Relay code ID is not configured");
  const address = validateIpiAddress(rawAddress, "Payment relay");
  const payload = await fetchJson(`${ENDPOINTS.rest}/cosmwasm/wasm/v1/contract/${encodeURIComponent(address)}`);
  verifyContractInfo(payload, address, PAYMENT_RELAY.codeId);
  const config = await queryVaultSmart(address, { config: {} });
  const vault = validateIpiAddress(config?.vault, "Relay vault");
  const slot = verifiedRelaySlot(config);
  if (expectedVault && vault !== expectedVault) throw new Error("Payment relay belongs to a different vault");
  return { address, vault, slot, codeId: PAYMENT_RELAY.codeId };
}

async function validatePaymentRelayPool(rawRelays: unknown, rawVault: unknown): Promise<PaymentRelay[]> {
  if (!Array.isArray(rawRelays) || rawRelays.length !== PAYMENT_RELAY.count) {
    throw new Error(`Exactly ${PAYMENT_RELAY.count} payment relays are required`);
  }
  const vault = validateIpiAddress(rawVault, "Vault");
  const addresses = rawRelays.map((address) => validateIpiAddress(address, "Payment relay"));
  if (new Set(addresses).size !== PAYMENT_RELAY.count) throw new Error("Payment relay addresses must be unique");
  const relays = await Promise.all(addresses.map((address) => verifyPaymentRelay(address, vault)));
  const slots = relays.map((relay) => relay.slot).sort((left, right) => left - right);
  if (slots.some((slot, index) => slot !== index)) throw new Error("Payment relay slots must cover 0 through 4 exactly once");
  return relays;
}

function shuffledRelayRoute(relays: PaymentRelay[]): PaymentRelay[] {
  const route = [...relays];
  for (let index = route.length - 1; index > 0; index -= 1) {
    const selected = randomInt(index + 1);
    [route[index], route[selected]] = [route[selected], route[index]];
  }
  return route;
}

async function verifyVaultContract(contractAddress: string): Promise<string> {
  if (!CARD_VAULT.codeId) throw new Error("IPI Card Vault code ID is not configured");
  const payload = await fetchJson(`${ENDPOINTS.rest}/cosmwasm/wasm/v1/contract/${encodeURIComponent(contractAddress)}`);
  verifyContractInfo(payload, contractAddress, CARD_VAULT.codeId);
  return CARD_VAULT.codeId;
}

function normalizeVaultMember(raw: any): VaultMember {
  return { address: validateCardAddress(raw?.address, "Member") };
}

function normalizeVaultInvitation(raw: any): VaultInvitation {
  return { address: validateCardAddress(raw?.address, "Invited card") };
}

async function queryVaultStatus(rawContractAddress: unknown, currentCardAddress: string): Promise<VaultStatus> {
  const contractAddress = validateIpiAddress(rawContractAddress, "Vault");
  const [codeId, balance, config, member, invitation, members, invitations] = await Promise.all([
    verifyVaultContract(contractAddress),
    queryBalance(contractAddress),
    queryVaultSmart(contractAddress, { config: {} }),
    queryVaultSmart(contractAddress, { member: { address: currentCardAddress } }),
    queryVaultSmart(contractAddress, { invitation: { address: currentCardAddress } }),
    queryVaultSmart(contractAddress, { members: { start_after: null, limit: 100 } }),
    queryVaultSmart(contractAddress, { invitations: { start_after: null, limit: 100 } }),
  ]);
  const memberCount = Number(config?.member_count);
  if (config?.denom !== CHAIN.baseDenom || !Number.isSafeInteger(memberCount) || memberCount < 1) {
    throw new Error("Vault configuration is malformed");
  }
  if (!Array.isArray(members?.members) || !Array.isArray(invitations?.invitations)) {
    throw new Error("Vault member list is malformed");
  }
  const currentMember = member?.member === null || member?.member === undefined
    ? null
    : normalizeVaultMember(member.member);
  const currentInvitation = invitation?.invitation === null || invitation?.invitation === undefined
    ? null
    : normalizeVaultInvitation(invitation.invitation);
  if (currentMember && currentMember.address !== currentCardAddress) throw new Error("Vault returned a different member");
  if (currentInvitation && currentInvitation.address !== currentCardAddress) throw new Error("Vault returned a different invitation");
  return {
    contractAddress,
    codeId,
    balance,
    memberCount,
    currentMember,
    currentInvitation,
    members: members.members.map(normalizeVaultMember),
    invitations: invitations.invitations.map(normalizeVaultInvitation),
  };
}

async function signReviewedTransaction(pending: { signDoc: SignDoc; publicKey: string; credentialSalt: string | null }): Promise<{ txBytes: Uint8Array; expectedHash: string }> {
  let signingCredential: Buffer | null = null;
  try {
    const account = await accountSummary();
    if (!account.exists || !account.address || !account.publicKey) throw new Error("Insert an initialized IPI Card");
    if (!account.cardConnected) throw new Error("Insert or tap the IPI Card that opened this wallet session");
    if (!account.security.supported) throw new Error("The IPI signing profile does not provide password security");
    if (account.publicKey !== pending.publicKey || account.credentialSalt !== pending.credentialSalt) {
      throw new Error("The signing card changed after transaction review");
    }
    if (!unlockSession) throw new Error("Unlock the IPI Card in Security before signing");
    signingCredential = unlockSession.consume(account.publicKey);
    unlockSession = null;
    const digest = keccak_256(SignDoc.encode(pending.signDoc).finish());
    const signature = await signCardDigest("ipi", account.publicKey, account.credentialSalt ?? "", digest, signingCredential);
    const txBytes = TxRaw.encode(TxRaw.fromPartial({ bodyBytes: pending.signDoc.bodyBytes, authInfoBytes: pending.signDoc.authInfoBytes, signatures: [signature] })).finish();
    const expectedHash = bytesToHex(sha256(txBytes)).toUpperCase();
    return { txBytes, expectedHash };
  } finally {
    signingCredential?.fill(0);
  }
}

function eventText(raw: unknown): string {
  if (typeof raw !== "string") return "";
  if (raw === "_contract_address" || raw === "contract_address" || raw.startsWith("ipi1")) return raw;
  try {
    const decoded = Buffer.from(raw, "base64").toString("utf8");
    if (decoded === "_contract_address" || decoded === "contract_address" || decoded.startsWith("ipi1")) return decoded;
    return raw;
  } catch {
    return raw;
  }
}

function instantiatedContractAddresses(events: unknown[], label: string): string[] {
  const addresses: string[] = [];
  for (const rawEvent of events) {
    const event = rawEvent as Record<string, any>;
    if (!Array.isArray(event?.attributes)) continue;
    for (const rawAttribute of event.attributes) {
      const attribute = rawAttribute as Record<string, unknown>;
      const key = eventText(attribute.key);
      if (key !== "_contract_address" && key !== "contract_address") continue;
      const address = validateIpiAddress(eventText(attribute.value), label);
      if (!addresses.includes(address)) addresses.push(address);
    }
  }
  return addresses;
}

function instantiatedContractAddress(events: unknown[]): string {
  const [address] = instantiatedContractAddresses(events, "Created vault");
  if (address) return address;
  throw new Error("The instantiate transaction did not report a vault address");
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) throw new Error("IPC request came from an untrusted frame");
  const sender = new URL(event.senderFrame.url);
  const trusted = app.isPackaged ? sender.href === walletEntry
    : isDevelopment ? sender.origin === "http://127.0.0.1:5173"
      : sender.protocol === "file:" && fileURLToPath(sender) === join(currentDir, "../dist/index.html");
  if (!trusted) throw new Error("IPC request came from an untrusted origin");
}

function handleIpc(channel: string, listener: (event: IpcMainInvokeEvent, ...arguments_: any[]) => unknown): void {
  ipcMain.handle(channel, (event, ...arguments_) => {
    assertTrustedSender(event);
    if (sharedPath !== undefined && /^(vault:|send:|checkout:|account:balance|network:status|assets:nfts|payments:incoming)/.test(channel)) {
      throw new Error("Legacy IPI operations are disabled in shared mode");
    }
    if (channel.startsWith("vault:") && channel !== "vault:configuration" && !CARD_VAULT.codeId) {
      throw new Error("Card Vault V1 is unavailable on IPI R1 Finance");
    }
    if (!CHECKOUT_AVAILABLE && (channel === "checkout:review" || channel === "checkout:execute")) {
      throw new Error("Terminal Checkout V2 is unavailable on IPI R1 Finance");
    }
    return listener(event, ...arguments_);
  });
}

// A trusted URL in a different window must not control the wallet.
function walletWindow(event: IpcMainInvokeEvent): BrowserWindow {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || event.sender.isDestroyed()) {
    throw new Error("Window controls require the active wallet window");
  }
  return mainWindow;
}

function windowState(window: BrowserWindow) {
  return { maximized: window.isMaximized(), fullScreen: window.isFullScreen() };
}

handleIpc("window:get-state", event => windowState(walletWindow(event)));
handleIpc("window:minimize", event => walletWindow(event).minimize());
handleIpc("window:close", event => walletWindow(event).close());
handleIpc("window:toggle-maximize", event => {
  const window = walletWindow(event);
  if (window.isFullScreen()) window.setFullScreen(false);
  else if (window.isMaximized()) window.unmaximize();
  else window.maximize();
});

handleIpc("network:status", async () => {
  const checkedAt = new Date().toISOString();
  try {
    const height = await financeHeight();
    return { checkedAt, cosmos: { online: true, height, error: null } };
  } catch {
    return { checkedAt, cosmos: { online: false, height: null, error: "Cannot verify the IPI R1 Finance node" } };
  }
});

handleIpc("external:open", async (_event, rawUrl: unknown) => {
  if (typeof rawUrl !== "string") throw new TypeError("URL is required");
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || url.username || url.password || url.port || !ALLOWED_EXTERNAL_HOSTS.has(url.hostname)) {
    throw new Error("External URL is not allowed");
  }
  await shell.openExternal(url.toString());
});

handleIpc("clipboard:write-address", (_event, rawAddress: unknown) => {
  if (typeof rawAddress !== "string") throw new TypeError("Address is required");
  const address = rawAddress.toLowerCase().startsWith("ipi1")
    ? validateIpiAddress(rawAddress)
    : rawAddress.toLowerCase().startsWith("0x")
      ? validateEthereumAddress(rawAddress)
      : validateBitcoinMainnetAddress(rawAddress);
  clipboard.writeText(address);
});

handleIpc("clipboard:write-tx-hash", (_event, owner, hash: unknown) => {
  ownerAddress(owner);
  if (typeof hash !== "string" || !cardTransfers.hasHash(hash)) {
    throw new Error("Unknown transfer for this wallet session");
  }
  clipboard.writeText(hash);
});

handleIpc("wallet:status", async () => walletSummary());

handleIpc("wallet:logout", async () => {
  resetCardSession();
  setImmediate(() => app.quit());
  return { closed: true };
});

// A resume check must never create a signing session or invoke recovery.
async function verifyProfile(asset: "ipi" | ChainSelector, rawCredential: unknown, rawExpectedSalt: unknown, expectedKey?: string) {
  const epoch = cardContacts.epoch;
  const card = await cardBridge("status-profile", asset) as CardBridgeStatus;
  if (expectedKey && (card.publicKey !== expectedKey || card.profile !== "secure-v3" || epoch !== cardContacts.epoch)) {
    throw new Error("Card changed or contacts locked");
  }
  const salt = validateExpectedSalt(rawExpectedSalt, card);
  if (!salt || !card.initialized || !card.publicKey || !card.security.recoverySupported
    || card.security.state !== "locked" || !card.security.triesRemaining) {
    throw new Error("Cannot verify this card profile for initialization");
  }
  const credential = validateCredential(rawCredential);
  try {
    const result = await withCredentialHex(credential, (hex) => cardBridge("verify-profile", asset, hex, salt));
    if (result?.verified !== true || result.reader !== card.reader) throw new Error("Card verification was not confirmed");
  } finally {
    credential.fill(0);
  }
}

handleIpc("wallet:verify-profile", (_event, rawAsset: unknown, credential: unknown, salt: unknown) =>
  verifyProfile(rawAsset === "ipi" ? "ipi" : validateChainSelector(rawAsset), credential, salt));

handleIpc("chains:initialize", async (_event, rawChain: unknown, rawCredential: unknown, rawRecoveryCredential: unknown, rawExpectedSalt: unknown) => {
  const chain = validateChainSelector(rawChain);
  const card = await cardBridge("status-profile", chain) as CardBridgeStatus;
  const credential = validateCredential(rawCredential);
  const recoveryCredential = validateCredential(rawRecoveryCredential);
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  try {
    await withCredentialHex(credential, (hex) => withCredentialHex(recoveryCredential, (recoveryHex) => cardBridge("initialize-profile", chain, hex, recoveryHex, expectedSalt)));
    return await chainAccountSummary(chain);
  } finally {
    credential.fill(0);
    recoveryCredential.fill(0);
  }
});

handleIpc("chains:recover", async (_event, rawChain: unknown, rawRecoveryCredential: unknown, rawNextCredential: unknown, rawExpectedSalt: unknown) => {
  const chain = validateChainSelector(rawChain);
  const card = await cardBridge("status-profile", chain) as CardBridgeStatus;
  const recoveryCredential = validateCredential(rawRecoveryCredential);
  const nextCredential = validateCredential(rawNextCredential);
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  try {
    await withCredentialHex(recoveryCredential, (recoveryHex) => withCredentialHex(nextCredential, (nextHex) => cardBridge("recover-profile", chain, recoveryHex, nextHex, expectedSalt)));
    return await chainAccountSummary(chain);
  } finally {
    recoveryCredential.fill(0);
    nextCredential.fill(0);
  }
});

handleIpc("chains:unlock", async (_event, rawChain: unknown, rawCredential: unknown, rawExpectedSalt: unknown) => {
  const chain = validateChainSelector(rawChain);
  const card = await cardBridge("status-profile", chain) as CardBridgeStatus;
  const credential = validateCredential(rawCredential);
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  try {
    await withCredentialHex(credential, (hex) => cardBridge("verify-profile", chain, hex, expectedSalt));
    return await chainAccountSummary(chain);
  } finally {
    credential.fill(0);
  }
});

handleIpc("chains:change-password", async (_event, rawChain: unknown, rawCurrentCredential: unknown, rawNextCredential: unknown, rawExpectedSalt: unknown) => {
  const chain = validateChainSelector(rawChain);
  const card = await cardBridge("status-profile", chain) as CardBridgeStatus;
  const currentCredential = validateCredential(rawCurrentCredential);
  const nextCredential = validateCredential(rawNextCredential);
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  try {
    await withCredentialHex(currentCredential, (currentHex) => withCredentialHex(
      nextCredential,
      (nextHex) => cardBridge("change-password-profile", chain, currentHex, nextHex, expectedSalt),
    ));
    return await chainAccountSummary(chain);
  } finally {
    currentCredential.fill(0);
    nextCredential.fill(0);
  }
});

handleIpc("chains:lock", async (_event, rawChain: unknown) => {
  const chain = validateChainSelector(rawChain);
  return chainAccountSummary(chain);
});

handleIpc("chains:balance", async (_event, rawChain: unknown, rawAddress: unknown) => {
  const chain = validateChainSelector(rawChain);
  const address = chain === "ethereum"
    ? validateEthereumAddress(rawAddress)
    : validateBitcoinMainnetAddress(rawAddress);
  const amount = chain === "ethereum"
    ? await queryEthereumBalance(address)
    : await queryBitcoinBalance(address);
  return { chain, address, amount };
});

handleIpc("account:initialize-card", async (_event, rawCredential: unknown, rawRecoveryCredential: unknown, rawExpectedSalt: unknown) => {
  const generation = clearUnlockCredential();
  const card = await cardBridge("status-profile", "ipi") as CardBridgeStatus;
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  const credential = validateCredential(rawCredential);
  const recoveryCredential = validateCredential(rawRecoveryCredential);
  try {
    const result = await withCredentialHex(credential, (hex) => withCredentialHex(recoveryCredential, (recoveryHex) => cardBridge("initialize-profile", "ipi", hex, recoveryHex, expectedSalt)));
    if (!result?.initialized || result.reader !== card.reader || result.profile !== card.profile || !result.publicKey) {
      throw new Error("Card initialization could not be confirmed. Check the original card before continuing.");
    }
    return await completeUnlock(generation, credential, { ...card, publicKey: result.publicKey }, "initialization");
  } finally {
    credential.fill(0);
    recoveryCredential.fill(0);
  }
});

handleIpc("security:recover", async (_event, rawRecoveryCredential: unknown, rawNextCredential: unknown, rawExpectedSalt: unknown) => {
  clearAllUnlocks();
  const card = await cardBridge("status-profile", "ipi") as CardBridgeStatus;
  const recoveryCredential = validateCredential(rawRecoveryCredential);
  const nextCredential = validateCredential(rawNextCredential);
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  try {
    await withCredentialHex(recoveryCredential, (recoveryHex) => withCredentialHex(nextCredential, (nextHex) => cardBridge("recover-profile", "ipi", recoveryHex, nextHex, expectedSalt)));
    return await accountSummary();
  } finally {
    recoveryCredential.fill(0);
    nextCredential.fill(0);
  }
});

handleIpc("security:unlock", async (_event, rawCredential: unknown, rawExpectedSalt: unknown) => {
  // A review is immutable and already bound to this card's public key. Keep it
  // while the user visits Security to unlock the card for the reviewed action.
  const generation = clearUnlockCredential();
  const card = await cardBridge("status-profile", "ipi") as CardBridgeStatus;
  if (generation !== unlockGeneration) throw new Error("Unlock cancelled. Review the card again.");
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  const credential = validateCredential(rawCredential);
  try {
    const result = await withCredentialHex(credential, (hex) => cardBridge("verify-profile", "ipi", hex, expectedSalt));
    if (result?.verified !== true || result.reader !== card.reader) throw new Error("Card verification was not confirmed");
    return await completeUnlock(generation, credential, card, "unlock");
  } finally {
    credential.fill(0);
  }
});

handleIpc("security:change-password", async (_event, rawCurrentCredential: unknown, rawNextCredential: unknown, rawExpectedSalt: unknown) => {
  const generation = clearUnlockCredential();
  const card = await cardBridge("status-profile", "ipi") as CardBridgeStatus;
  const expectedSalt = validateExpectedSalt(rawExpectedSalt, card);
  const oldCredential = validateCredential(rawCurrentCredential); const newCredential = validateCredential(rawNextCredential);
  try {
    const result = await withCredentialHex(oldCredential, (oldHex) => withCredentialHex(
      newCredential,
      (newHex) => cardBridge("change-password-profile", "ipi", oldHex, newHex, expectedSalt),
    ));
    if (result?.changed !== true || result.reader !== card.reader) {
      throw new Error("Password change could not be confirmed. Check the original card before continuing.");
    }
    return await completeUnlock(generation, newCredential, card, "password change");
  } finally {
    oldCredential.fill(0);
    newCredential.fill(0);
  }
});

handleIpc("security:lock", async () => { clearAllUnlocks(); return accountSummary(); });

handleIpc("account:balance", async (_event, rawAddress: unknown) => {
  const session = cardTransfers;
  const address = ownerAddress(validateIpiAddress(rawAddress));
  await verifyFinanceNode();
  requireCurrentSession(session);
  const amount = await queryBalance(address);
  requireCurrentSession(session);
  return { address, amount };
});

function ownerAddress(expected: unknown): string {
  const account = publicWalletSession.account();
  if (!account?.address || expected !== account.address) throw new Error("Wallet account changed");
  return account.address;
}

function paymentStore(owner: unknown): PaymentRecovery {
  ownerAddress(owner);
  if (!recovery) throw new Error("Open an initialized IPI Card first");
  return recovery;
}

handleIpc("payments:recovery", (_, owner) => paymentStore(owner).mode);
handleIpc("payments:set-recovery", async (_, owner, enable) => {
  const store = paymentStore(owner);
  if (typeof enable !== "boolean") throw new Error("Invalid payment recovery setting");
  const account = await accountSummary();
  if (sendInProgress || !account.cardConnected || store !== paymentStore(owner)) {
    throw new Error("Connect the same card and wait for pending submissions to finish");
  }
  if (enable) {
    store.enable({ transfers: cardTransfers.pending(), checkouts: settlements.pending() });
    // An existing in-memory payment may already be close to expiry.
    sweepRecovery();
  } else store.disable();
  return store.mode;
});

function requireContactsWindow(event: IpcMainInvokeEvent): void {
  if (applicationQuitting || !walletWindow(event).isFocused()) throw new Error("Return to the wallet to open card contacts");
}

handleIpc("card-contacts:info", (event, owner) => {
  walletWindow(event);
  return cardContacts.info(owner);
});
handleIpc("card-contacts:initialize", (event, owner, salt, credential, ipiCredential, ipiSalt) => {
  requireContactsWindow(event);
  return cardContacts.initialize(owner, salt, credential, ipiCredential, ipiSalt);
});
handleIpc("card-contacts:unlock", (event, owner, salt, credential) => {
  requireContactsWindow(event);
  return cardContacts.unlock(owner, salt, credential);
});
handleIpc("card-contacts:save", (event, owner, token, item) => {
  requireContactsWindow(event);
  return cardContacts.save(owner, token, item);
});
handleIpc("card-contacts:remove", (event, owner, token, id) => {
  requireContactsWindow(event);
  return cardContacts.remove(owner, token, id);
});
handleIpc("card-contacts:lock", event => {
  walletWindow(event);
  cardContacts.lock();
});

function addressBook(owner: unknown): AddressBook {
  return new AddressBook(app.getPath("userData"), ownerAddress(owner));
}

handleIpc("contacts:list", (_, owner) => addressBook(owner).list());
handleIpc("contacts:save", (_, owner, input) => addressBook(owner).save(input));
handleIpc("contacts:remove", (_, owner, id) => addressBook(owner).remove(id));
handleIpc("payments:incoming", async (_, owner, page) => {
  const session = cardTransfers;
  const result = await incomingPayments(ownerAddress(owner), page);
  requireCurrentSession(session);
  return result;
});

async function currentMainnetCard(chain: ChainSelector): Promise<MainnetIdentity> {
  const personal = await accountSummary();
  if (!personal.cardConnected || !personal.exists) throw new Error("Connect the initialized IPI Card");
  const account = await chainAccountSummary(chain, true);
  if (!account.initialized || !account.address || !account.publicKey || account.reader !== personal.reader ||
      !account.security.supported || account.security.state === "blocked" || !account.security.recoverySupported ||
      !account.credentialSalt || account.profile !== chain + "-mainnet-v2") {
    throw new Error("This transfer requires the corresponding recovery-enabled card profile");
  }
  return { chain, address: account.address, publicKey: account.publicKey, credentialSalt: account.credentialSalt };
}

// Only reviewed plans supply a digest. The renderer cannot pass a digest, a
// transaction, a fee, an RPC method, or a destination at execution time.
async function signCardDigest(
  asset: "ipi" | ChainSelector, key: string, salt: string, digest: Uint8Array, credential: Buffer,
): Promise<Uint8Array> {
  if (digest.length !== 32) throw new Error("Invalid signing digest");
  const card = await withCredentialHex(credential, hex =>
    cardBridge("sign-profile", asset, hex, bytesToHex(digest), salt)
  ) as { signatureDer: string; publicKey: string };
  const actual = secp256k1.Point.fromBytes(Buffer.from(card.publicKey, "hex")).toBytes(true);
  if (bytesToHex(actual) !== key) throw new Error("The signing card changed");
  const signature = compactLowSSignature(card.signatureDer);
  if (!secp256k1.verify(signature, digest, actual, { prehash: false, lowS: true, format: "compact" })) {
    throw new Error("Local signature verification failed");
  }
  return signature;
}

handleIpc("assets:catalog", (): AssetCatalog => ({
  evm: EVM_NETWORKS.map(({ name, chainId, symbol }) => ({ name, chainId, symbol, transfers: supportsTransfers(chainId) })),
  tokens: [...TOKEN_PRESETS],
  watch: [...WATCH_NETWORKS],
}));

if (sharedPath !== undefined) {
  let load: Promise<SharedWallet> | undefined;
  const shared = () => load ??= readSharedProfile(sharedPath).then(profile => {
    sharedWallet = new SharedWallet(profile, app.getPath("userData"), (plan, chain, key, timeout) =>
      makeMessagesSignDoc(plan.messages, Buffer.from(key, "hex"), plan.account.number, plan.account.sequence,
        plan.fee, plan.gas, "", chain, timeout), instantiatedContractAddress);
    return sharedWallet;
  });
  const sessionCheck = (card: string) => {
    ownerAddress(card);
    const session = cardTransfers;
    return () => {
      requireCurrentSession(session);
      ownerAddress(card);
    };
  };
  handleIpc("shared:acknowledge", async (_, card, hash) => {
    const current = sessionCheck(card);
    return (await shared()).acknowledge(card, hash, current);
  });
  handleIpc("shared:discover", async (_, card) => {
    const current = sessionCheck(card);
    const wallet = await shared();
    if (wallet.store.read(card).pending) throw new Error("Check the outstanding transaction before changing wallets");
    return discoverWallets(wallet.profile, card, current);
  });
  handleIpc("shared:status", async (_, card, requested) => {
    const current = sessionCheck(card);
    return (await shared()).status(card, requested, current);
  });
  async function activeNetwork(card: string, vault: string) {
    const current = sessionCheck(card);
    return (await shared()).readNetwork(card, vault, current);
  }
  handleIpc("shared:page", async (_, card, vault, inventory, cursor) =>
    (await activeNetwork(card, vault)).page(card, vault, inventory, cursor));
  handleIpc("shared:incoming", async (_, card, vault, page) => {
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new Error("Invalid incoming page");
    const net = await activeNetwork(card, vault);
    await net.member(card, vault);
    const query = new URLSearchParams({
      query: "transfer.recipient='" + vault + "'", order_by: "ORDER_BY_DESC", page: String(page), limit: "10",
    });
    const data = await net.rest.get("/cosmos/tx/v1beta1/txs?" + query, 2 * 1024 * 1024);
    net.current();
    return parseIncoming(data, vault, page);
  });
  handleIpc("shared:item-history", async (_, card, vault, token, page) =>
    (await activeNetwork(card, vault)).itemHistory(card, vault, token, page));
  handleIpc("shared:history", async (_, card, vault, cursor) =>
    (await activeNetwork(card, vault)).history(card, vault, cursor));
  handleIpc("shared:copy", async (_, card, target) => {
    const current = sessionCheck(card);
    if (card !== target) {
      const net = await activeNetwork(card, target);
      await net.member(card, target);
    }
    current();
    clipboard.writeText(address(target));
  });
  handleIpc("shared:review", async (_, card, vault, action) => {
    if (sendInProgress) throw new Error("Another transaction is in progress");
    const current = sessionCheck(card);
    const generation = authorizationGeneration;
    const account = await accountSummary();
    if (account.address !== card || !account.cardConnected || !account.publicKey || !account.security.supported) {
      throw new Error("Insert your initialized IPI Card");
    }
    return (await shared()).review(card, vault, action,
      { publicKey: account.publicKey, credentialSalt: account.credentialSalt }, () => {
        current();
        if (generation !== authorizationGeneration) throw new Error("Card locked. Start a new review.");
      });
  });
  handleIpc("shared:execute", async (_, rawId) => {
    const id = validateReviewId(rawId, "shared wallet");
    if (sendInProgress) throw new Error("Another transaction is in progress");
    const session = cardTransfers;
    const generation = authorizationGeneration;
    sendInProgress = true;
    try {
      return await (await shared()).execute(id, card => {
        requireCurrentSession(session);
        ownerAddress(card);
        if (generation !== authorizationGeneration) throw new Error("Wallet locked. Refresh to check transaction status.");
      }, signReviewedTransaction);
    } finally {
      sendInProgress = false;
    }
  });
}

let nftDeployment: ReturnType<typeof readNftDeployment> | undefined;
handleIpc("assets:nfts", async (_, rawOwner, startAfter) => {
  const session = cardTransfers;
  const owner = ownerAddress(rawOwner);
  const requireSession = () => {
    requireCurrentSession(session);
    ownerAddress(owner);
  };
  // Keep the collection fixed throughout this run, including across page changes.
  nftDeployment ??= readNftDeployment(process.env.IPI_WALLET_NFT_DEPLOYMENT, null);
  try {
    const pinned = await nftDeployment;
    requireSession();
    return await nftPage(pinned ?? financeDigital, owner, startAfter, requireSession);
  } catch {
    // Keep file paths and untrusted REST/JSON diagnostics out of IPC errors.
    requireSession();
    throw new Error("Cannot verify the NFT collection or ownership");
  }
});

function cardAddress({ id, profile }: NativeCoin): string | undefined {
  const active = publicWalletSession.chain(profile);
  if (!active?.initialized || !active.publicKey || !active.address) return;
  return nativeAddress(id, profile, Buffer.from(active.publicKey, "hex"));
}

handleIpc("assets:native-addresses", (_, owner, ids: unknown) => {
  ownerAddress(owner);
  if (ids !== undefined && (!Array.isArray(ids) || ids.length > NATIVE_COINS.length)) {
    throw new Error("Invalid native network list");
  }
  // Validate the entire selection before deriving any addresses. Only legacy callers omit it.
  const coins = ids === undefined ? NATIVE_COINS : Array.from(new Set(ids), nativeCoin);
  const result: NativeAddresses = {};
  for (const coin of coins) {
    const address = cardAddress(coin);
    if (address) result[coin.id] = address;
  }
  return result;
});

handleIpc("assets:copy-native", (_, owner, id, expected) => {
  ownerAddress(owner);
  const address = cardAddress(nativeCoin(id));
  if (!address || address !== expected) throw new Error("Card account changed");
  clipboard.writeText(address);
});

function walletEvmAddress(owner: unknown, expected: unknown): string {
  ownerAddress(owner);
  const account = publicWalletSession.chain("ethereum");
  if (!account?.initialized || !account.address || !account.publicKey || account.address !== expected) {
    throw new Error("Open the matching Ethereum card profile first");
  }
  return account.address;
}

handleIpc("assets:evm-balance", async (_, owner, address, target) => {
  const session = cardTransfers;
  const result = await evmBalance(walletEvmAddress(owner, address), target);
  requireCurrentSession(session);
  walletEvmAddress(owner, address);
  return result;
});

handleIpc("assets:solana-tokens", async (_, owner, raw) => {
  const session = cardTransfers;
  ownerAddress(owner);
  const rows = await solanaTokens(raw);
  requireCurrentSession(session);
  ownerAddress(owner);
  return rows;
});

handleIpc("assets:watch-balance", async (_, owner, id, raw) => {
  const session = cardTransfers;
  ownerAddress(owner);
  const address = watchAddress(id, raw);
  const balance = await watchBalance(id, address);
  requireCurrentSession(session);
  ownerAddress(owner);
  return { id, address, balance };
});

function paymentTarget(chain: ChainSelector | undefined, raw: unknown): PaymentTarget | undefined {
  if (raw === undefined) return;
  if (raw && typeof raw === "object" && "native" in raw) {
    const coin = nativeTarget(raw);
    if (chain && nativeCoin(coin.native).profile !== chain) throw new Error("Wrong card profile for this network");
    return coin;
  }
  if (chain === "bitcoin") throw new Error("Unexpected network selection for Bitcoin");
  const target = evmTarget(raw);
  transferCurrency(target);
  return target;
}

// Existing ETH, BTC and EVM permissions never authorize the new ledgers.
function signingEnabled(target?: PaymentTarget): boolean {
  if (!mainnetEnabled) return false;
  if (isNative(target)) {
    if (nativeCoin(target.native).cosmosChain) return cosmosEnabled;
    const utxo = target.native === "dogecoin" || target.native === "litecoin" || target.native === "dash";
    return nativeEnabled && (!utxo || utxoBroadcastReady());
  }
  return sameTarget(target) || multichainEnabled;
}

handleIpc("mainnet:enabled", (_, raw) => signingEnabled(paymentTarget(undefined, raw)));
handleIpc("mainnet:history", (_, rawChain, rawTarget) => {
  const chain = validateChainSelector(rawChain);
  const target = paymentTarget(chain, rawTarget);
  const sender = isNative(target) ? cardAddress(nativeCoin(target.native)) : publicWalletSession.chain(chain)?.address;
  return mainnetHistory.filter(item => item.chain === chain && item.sender === sender &&
    (isNative(target) ? item.coin?.native === target.native : !item.coin && sameTarget(item.asset, target)));
});
handleIpc("mainnet:review", async (_, rawChain, recipient, amount, rawTarget) => {
  const generation = authorizationGeneration;
  const chain = validateChainSelector(rawChain);
  const target = paymentTarget(chain, rawTarget);
  const identity = await currentMainnetCard(chain);
  identity.target = target;
  if (generation !== authorizationGeneration) throw new Error("Card changed. Review the transfer again.");
  const review = await mainnetTransfers.review(identity, recipient, amount);
  const uncertain = mainnetHistory.find(item => item.state === "unknown" && item.chain === identity.chain &&
    samePaymentTarget(item.coin ?? item.asset, target) && item.sender === review.sender &&
    item.recipient === review.recipient && item.amount === review.amount);
  if (uncertain) {
    review.details.unshift("An earlier payment of this amount to the same address may have succeeded. Check " + uncertain.txHash + " before sending again.");
  }
  return review;
});

handleIpc("mainnet:execute", async (_, rawChain, id, rawCredential, salt, rawTarget) => {
  const chain = validateChainSelector(rawChain);
  const target = paymentTarget(chain, rawTarget);
  if (!signingEnabled(target)) throw new Error("Mainnet signing is disabled in this installation");
  if (sendInProgress) throw new Error("Another transaction is already in progress");
  const generation = authorizationGeneration;
  const session = cardTransfers;
  sendInProgress = true;
  try {
    const identity = await currentMainnetCard(chain);
    identity.target = target;
    if (salt !== identity.credentialSalt || generation !== authorizationGeneration) throw new Error("Card changed after review");
    const result = await mainnetTransfers.execute(id, identity, async digest => {
      const current = await currentMainnetCard(chain);
      if (current.publicKey !== identity.publicKey || current.credentialSalt !== identity.credentialSalt ||
          generation !== authorizationGeneration) throw new Error("Card changed before signing");
      const credential = validateCredential(rawCredential);
      try {
        return await signCardDigest(chain, identity.publicKey, identity.credentialSalt, digest, credential);
      } finally { credential.fill(0); }
    });
    requireCurrentSession(session);
    mainnetHistory.unshift(result);
    mainnetHistory.length = Math.min(mainnetHistory.length, 20);
    return result;
  } finally { sendInProgress = false; }
});

async function checkoutPlan(request: CheckoutRequest, buyer: string, key: string) {
  paymentStore(buyer).assertReady();
  settlements.assertAvailable(request);
  await financeHeight();
  const [balance, info] = await Promise.all([queryBalance(buyer), queryAccount(buyer), verifyCheckout(request, buyer)]);
  // The one-item plan matches Tokenomy's reference fee. Add 50k gas per extra item.
  const gas = CHAIN.gasLimit + BigInt(request.products.length - 1) * 50_000n;
  const fee = BigInt(CHAIN.feeBase) * gas / CHAIN.gasLimit;
  const total = BigInt(request.total_amount) + fee;
  if (total > BigInt(balance)) throw new Error("Checkout total including fee exceeds the card balance");
  const signDoc = makeMessageSignDoc(checkoutMessage(request), Buffer.from(key, "hex"), info.accountNumber, info.sequence, fee.toString(), gas);
  return { signDoc, fee: fee.toString(), total: total.toString() };
}

handleIpc("checkout:review", async (_, raw) => {
  if (sendInProgress) throw new Error("Another transaction is already in progress");
  const generation = authorizationGeneration;
  const account = await accountSummary();
  requireIpiAccount(account);
  if (!account.credentialSalt || account.security.state === "blocked") throw new Error("Checkout requires a protected and unblocked IPI profile");
  const request = decodeCheckout(raw, account.address);
  const plan = await checkoutPlan(request, account.address, account.publicKey);
  const expiresAt = Math.min(Date.now() + REVIEW_TTL_MS, request.expires_at_ms);
  if (generation !== authorizationGeneration || Date.now() >= expiresAt) throw new Error("Checkout expired or wallet changed");
  const review: CheckoutReview = { reviewId: randomUUID(), request, expiresAt, total: plan.total, fee: plan.fee };
  pendingCheckout = { review, signDoc: plan.signDoc, publicKey: account.publicKey, salt: account.credentialSalt };
  return review;
});

handleIpc("checkout:execute", async (_, rawId, rawCredential, expectedSalt) => {
  if (sendInProgress) throw new Error("Another transaction is already in progress");
  const id = validateReviewId(rawId, "checkout");
  const pending = pendingCheckout;
  if (!pending || pending.review.reviewId !== id || pending.review.expiresAt <= Date.now()) throw new Error("Review the checkout again");
  const generation = authorizationGeneration;
  const session = cardTransfers;
  pendingCheckout = null;
  sendInProgress = true;
  try {
    const { review, publicKey, salt, signDoc } = pending;
    const { request } = review;
    const fresh = await checkoutPlan(request, request.buyer, publicKey);
    if (!Buffer.from(SignDoc.encode(fresh.signDoc).finish()).equals(SignDoc.encode(signDoc).finish())) {
      throw new Error("Checkout or account sequence changed. Review it again.");
    }
    const current = await accountSummary();
    if (!current.cardConnected || !current.security.supported || current.security.state === "blocked" || current.address !== request.buyer ||
        current.publicKey !== publicKey || current.credentialSalt !== salt || salt !== expectedSalt ||
        generation !== authorizationGeneration || Date.now() >= review.expiresAt) {
      throw new Error("Card changed or checkout expired. Review it again.");
    }
    clearUnlockCredential();
    const credential = validateCredential(rawCredential);
    let signature: Uint8Array;
    try {
      signature = await signCardDigest("ipi", publicKey, salt, keccak_256(SignDoc.encode(signDoc).finish()), credential);
    } finally { credential.fill(0); }
    if (generation !== authorizationGeneration || Date.now() >= review.expiresAt) throw new Error("Authorization expired before submission");
    const txBytes = TxRaw.encode({ bodyBytes: signDoc.bodyBytes, authInfoBytes: signDoc.authInfoBytes, signatures: [signature] }).finish();
    const outcome = await settlements.submit(request, txBytes, bytesToHex(sha256(txBytes)).toUpperCase());
    requireCurrentSession(session);
    return outcome;
  } finally { sendInProgress = false; }
});

handleIpc("checkout:history", (_, owner) => {
  ownerAddress(owner);
  return settlements.list();
});
handleIpc("checkout:check", async (_, owner, id) => {
  ownerAddress(owner);
  const session = cardTransfers;
  const outcome = await settlements.check(id);
  requireCurrentSession(session);
  return outcome;
});

handleIpc("send:history", (_, owner, page) => {
  ownerAddress(owner);
  return cardTransfers.list(page);
});

handleIpc("send:inspect", async (_, owner, hash) => {
  ownerAddress(owner);
  const session = cardTransfers;
  await verifyFinanceNode();
  requireCurrentSession(session);
  const result = await session.inspect(hash);
  requireCurrentSession(session);
  return result;
});

handleIpc("send:recheck", async (_event, owner, hash: unknown) => {
  ownerAddress(owner);
  const session = cardTransfers;
  if (typeof hash !== "string" || !session.hasHash(hash.toUpperCase())) throw new Error("Unknown transfer for this wallet session");
  await verifyFinanceNode();
  requireCurrentSession(session);
  const result = await session.recheck(hash);
  requireCurrentSession(session);
  return result;
});

handleIpc("send:review", async (_event, rawRecipient: unknown, rawAmount: unknown) => {
  const account = await accountSummary();
  const session = cardTransfers;
  if (!account.exists || !account.address || !account.publicKey) throw new Error("Insert an initialized IPI Card");
  if (!account.security.supported) throw new Error("The IPI signing profile does not provide password security");
  paymentStore(account.address).assertReady();
  const recipient = validateIpiAddress(rawRecipient);
  if (recipient === account.address) throw new Error("Recipient must differ from sender");
  const amount = displayAmountToUint128(rawAmount, CHAIN.decimals);
  await financeHeight();
  requireCurrentSession(session);
  const [balance, chainAccount] = await Promise.all([queryBalance(account.address), queryAccount(account.address)]);
  if (BigInt(amount) + BigInt(CHAIN.feeBase) > BigInt(balance)) throw new Error("Amount plus fee exceeds wallet balance");
  const signDoc = makeSignDoc(
    account.address,
    recipient,
    amount,
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
  );
  const reviewId = randomUUID();
  const expiresAt = Date.now() + REVIEW_TTL_MS;
  const review: SendReview = {
    reviewId,
    expiresAt: new Date(expiresAt).toISOString(),
    sender: account.address,
    recipient,
    amount,
    fee: CHAIN.feeBase,
    balance,
    chainId: CHAIN.cosmosChainId,
    hasPendingMatch: session.hasPendingMatch(recipient, amount),
  };
  requireCurrentSession(session);
  pendingReviews.clear();
  pendingReviews.set(reviewId, { review, signDoc, publicKey: account.publicKey, credentialSalt: account.credentialSalt, expiresAt });
  return review;
});

handleIpc("send:execute", async (_event, rawReviewId: unknown) => {
  const session = cardTransfers;
  if (sendInProgress) throw new Error("Another transaction is already in progress");
  const reviewId = validateReviewId(rawReviewId, "transfer");
  sendInProgress = true;
  try {
    const pending = pendingReviews.get(reviewId);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingReviews.delete(reviewId);
      throw new Error("Transfer review expired; review the transaction again");
    }
    const account = await accountSummary();
    if (!account.exists || !account.address || !account.publicKey) throw new Error("Insert an initialized IPI Card");
    if (!account.cardConnected) throw new Error("Insert or tap the IPI Card that opened this wallet session");
    if (!account.security.supported) throw new Error("The IPI signing profile does not provide password security");
    if (account.publicKey !== pending.publicKey || account.address !== pending.review.sender || account.credentialSalt !== pending.credentialSalt) {
      throw new Error("The signing card changed after transaction review");
    }
    await financeHeight();
    requireCurrentSession(session);
    const [balanceBefore, info] = await Promise.all([queryBalance(account.address), queryAccount(account.address)]);
    const rebuilt = makeSignDoc(account.address, pending.review.recipient, pending.review.amount,
      Buffer.from(account.publicKey, "hex"), info.accountNumber, info.sequence);
    if (!Buffer.from(SignDoc.encode(rebuilt).finish()).equals(SignDoc.encode(pending.signDoc).finish())) {
      pendingReviews.delete(reviewId);
      throw new Error("Account or network changed. Review the transfer again.");
    }
    if (BigInt(pending.review.amount) + BigInt(CHAIN.feeBase) > BigInt(balanceBefore)) throw new Error("Amount plus fee exceeds wallet balance");
    if (!unlockSession?.matches(pending.publicKey)) throw new Error("Unlock the IPI Card in Security before signing");
    requireCurrentSession(session);
    if (pendingReviews.get(reviewId) !== pending || pending.expiresAt <= Date.now()) {
      throw new Error("Review this transfer again before signing");
    }
    paymentStore(account.address).assertReady();
    pendingReviews.delete(reviewId);
    const { txBytes, expectedHash } = await signReviewedTransaction(pending);
    requireCurrentSession(session);
    const transfer = await session.broadcast(txBytes, expectedHash, pending.review);
    requireCurrentSession(session);
    return transfer;
  } finally {
    sendInProgress = false;
  }
});

function requireIpiAccount(account: Awaited<ReturnType<typeof accountSummary>>): asserts account is typeof account & { address: string; publicKey: string } {
  if (!account.exists || !account.address || !account.publicKey) throw new Error("Insert an initialized IPI Card");
  if (!account.security.supported) throw new Error("The IPI signing profile does not provide password security");
}

function storeVaultReview(
  account: { publicKey: string; credentialSalt: string | null },
  review: Omit<VaultReview, "reviewId" | "expiresAt" | "chainId" | "codeId">,
  signDoc: SignDoc,
  routeSlots?: number[],
): VaultReview {
  if (!CARD_VAULT.codeId) throw new Error("IPI Card Vault code ID is not configured");
  pendingVaultReviews.clear();
  const reviewId = randomUUID();
  const expiresAt = Date.now() + REVIEW_TTL_MS;
  const complete: VaultReview = {
    ...review,
    reviewId,
    expiresAt: new Date(expiresAt).toISOString(),
    chainId: CHAIN.cosmosChainId,
    codeId: CARD_VAULT.codeId,
  };
  pendingVaultReviews.set(reviewId, {
    review: complete,
    routeSlots,
    signDoc,
    publicKey: account.publicKey,
    credentialSalt: account.credentialSalt,
    expiresAt,
  });
  return complete;
}

async function vaultSigningContext(
  fee: string, rawVaultAddress?: unknown, feePolicy: "execute" | "accept" | "controller" = "execute",
) {
  const account = await accountSummary();
  requireIpiAccount(account);
  const vaultAddress = rawVaultAddress === undefined
    ? null
    : validateIpiAddress(rawVaultAddress, "Vault");
  await financeHeight();
  const [controllerBalance, chainAccount, vaultBalance, grant] = await Promise.all([
    queryBalance(account.address),
    queryAccount(account.address),
    vaultAddress ? queryBalance(vaultAddress) : Promise.resolve("0"),
    vaultAddress && feePolicy !== "controller" ? queryVaultFeeGrant(vaultAddress, account.address) : null,
  ]);
  if (feePolicy === "accept") requireInvitationGrant(grant);
  const feeGranter = vaultAddress && coversVaultFee(grant, fee, feePolicy === "accept") && BigInt(vaultBalance) >= BigInt(fee)
    ? vaultAddress
    : null;
  if (!feeGranter && BigInt(controllerBalance) < BigInt(fee)) {
    if (!vaultAddress) {
      throw new Error("This card address needs at least 0.00225 IPI to create the shared account");
    }
    throw new Error("The shared wallet and active card address cannot pay the network fee");
  }
  return { account, controllerBalance, chainAccount, feeGranter };
}

handleIpc("vault:configuration", async () => ({
  available: CARD_VAULT.codeId !== null,
  codeId: CARD_VAULT.codeId,
  chainId: CHAIN.cosmosChainId,
  relayAvailable: PAYMENT_RELAY.codeId !== null,
  relayCodeId: PAYMENT_RELAY.codeId,
  relayCount: PAYMENT_RELAY.count,
}));

handleIpc("vault:status", async (_event, rawContractAddress: unknown) => {
  const account = await accountSummary();
  requireIpiAccount(account);
  return queryVaultStatus(rawContractAddress, account.address);
});

handleIpc("vault:relay-pool-status", async (_event, rawContractAddress: unknown, rawRelays: unknown) => {
  const account = await accountSummary();
  requireIpiAccount(account);
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (!status.currentMember) throw new Error("Only an active vault card can use its payment relays");
  const relays = await validatePaymentRelayPool(rawRelays, status.contractAddress);
  return {
    vault: status.contractAddress,
    relays: relays.sort((left, right) => left.slot - right.slot).map((relay) => relay.address),
  };
});

handleIpc("vault:review-create", async () => {
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(CARD_VAULT.instantiateFeeBase);
  const signDoc = makeVaultInstantiateSignDoc(
    account.address,
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
  );
  return storeVaultReview(account, {
    action: "create",
    signer: account.address,
    contractAddress: null,
    target: null,
    amount: null,
    fee: CARD_VAULT.instantiateFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: null,
  }, signDoc);
});

handleIpc("vault:review-invite", async (_event, rawContractAddress: unknown, rawCardAddress: unknown) => {
  const cardAddress = validateCardAddress(rawCardAddress, "Invited card");
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(CARD_VAULT.executeFeeBase, rawContractAddress);
  if (cardAddress === account.address) throw new Error("The active card is already connected");
  const [status, member, invitation] = await Promise.all([
    queryVaultStatus(rawContractAddress, account.address),
    queryVaultSmart(validateIpiAddress(rawContractAddress, "Vault"), { member: { address: cardAddress } }),
    queryVaultSmart(validateIpiAddress(rawContractAddress, "Vault"), { invitation: { address: cardAddress } }),
  ]);
  if (!status.currentMember) throw new Error("Only an active vault card can invite another card");
  if (member?.member) throw new Error("This card is already active in the vault");
  if (invitation?.invitation) throw new Error("This card already has a pending invitation");
  const requiredVaultBalance = BigInt(feeGranter ? CARD_VAULT.executeFeeBase : "0") + 1n;
  if (BigInt(status.balance) < requiredVaultBalance) {
    throw new Error("The shared wallet needs enough IPI to initialize the invited card controller");
  }
  const signDoc = makeVaultExecuteSignDoc(
    account.address,
    status.contractAddress,
    { invite_card: { address: cardAddress } },
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
    feeGranter,
  );
  return storeVaultReview(account, {
    action: "invite",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: cardAddress,
    amount: null,
    fee: CARD_VAULT.executeFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: status.balance,
  }, signDoc);
});

handleIpc("vault:review-accept", async (_event, rawContractAddress: unknown) => {
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(CARD_VAULT.executeFeeBase, rawContractAddress, "accept");
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (status.currentMember) throw new Error("This card is already active in the vault");
  if (!status.currentInvitation) throw new Error("This card has no pending invitation");
  const signDoc = makeVaultExecuteSignDoc(
    account.address,
    status.contractAddress,
    { accept_invitation: {} },
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
    feeGranter,
  );
  return storeVaultReview(account, {
    action: "accept",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: account.address,
    amount: null,
    fee: CARD_VAULT.executeFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: status.balance,
  }, signDoc);
});

async function requireCancelableInvitation(vaultAddress: string, target: string): Promise<void> {
  const [invitation, grant] = await Promise.all([
    queryVaultSmart(vaultAddress, { invitation: { address: target } }),
    queryVaultFeeGrant(vaultAddress, target),
  ]);
  if (invitation?.invitation?.address !== target) throw new Error("This card no longer has a pending invitation");
  requireInvitationGrant(grant);
}

handleIpc("vault:review-cancel", async (_event, rawContractAddress: unknown, rawCardAddress: unknown) => {
  const cardAddress = validateCardAddress(rawCardAddress, "Invited card");
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(CARD_VAULT.executeFeeBase, rawContractAddress);
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (!status.currentMember) throw new Error("Only an active vault card can cancel an invitation");
  await requireCancelableInvitation(status.contractAddress, cardAddress);
  const signDoc = makeVaultExecuteSignDoc(
    account.address,
    status.contractAddress,
    { cancel_invitation: { address: cardAddress } },
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
    feeGranter,
  );
  return storeVaultReview(account, {
    action: "cancel",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: cardAddress,
    amount: null,
    fee: CARD_VAULT.executeFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: status.balance,
  }, signDoc);
});

handleIpc("vault:review-remove", async (_event, rawContractAddress: unknown, rawCardAddress: unknown) => {
  const cardAddress = validateCardAddress(rawCardAddress, "Removed card");
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(CARD_VAULT.executeFeeBase, rawContractAddress);
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (!status.currentMember) throw new Error("Only an active vault card can remove a card");
  if (status.memberCount <= 1) throw new Error("The final active card cannot be removed");
  const member = await queryVaultSmart(status.contractAddress, { member: { address: cardAddress } });
  if (!member?.member) throw new Error("This card is no longer active in the vault");
  const signDoc = makeVaultExecuteSignDoc(
    account.address,
    status.contractAddress,
    { remove_card: { address: cardAddress } },
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
    feeGranter,
  );
  return storeVaultReview(account, {
    action: "remove",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: cardAddress,
    amount: null,
    fee: CARD_VAULT.executeFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: status.balance,
  }, signDoc);
});

handleIpc("vault:review-setup-relays", async (_event, rawContractAddress: unknown) => {
  if (!PAYMENT_RELAY.codeId) throw new Error("IPI Payment Relay code ID is not configured");
  const { account, controllerBalance, chainAccount, feeGranter } = await vaultSigningContext(
    PAYMENT_RELAY.setupFeeBase,
    rawContractAddress,
    "controller",
  );
  if (feeGranter) throw new Error("Payment relay setup must be paid by the active card address");
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (!status.currentMember) throw new Error("Only an active vault card can create its payment relays");
  const signDoc = makeRelaySetupSignDoc(
    account.address,
    status.contractAddress,
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
  );
  return storeVaultReview(account, {
    action: "setup-relays",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: null,
    amount: null,
    fee: PAYMENT_RELAY.setupFeeBase,
    feeGranter: null,
    controllerBalance,
    vaultBalance: status.balance,
    relayCodeId: PAYMENT_RELAY.codeId,
  }, signDoc);
});

handleIpc("vault:review-relay-transfer", async (
  _event,
  rawContractAddress: unknown,
  rawRelays: unknown,
  rawRecipient: unknown,
  rawAmount: unknown,
) => {
  if (!PAYMENT_RELAY.codeId) throw new Error("IPI Payment Relay code ID is not configured");
  const recipient = validateIpiAddress(rawRecipient);
  const amount = displayAmountToUint128(rawAmount, CHAIN.decimals);
  const [{ account, controllerBalance, chainAccount, feeGranter }, relays] = await Promise.all([
    vaultSigningContext(PAYMENT_RELAY.paymentFeeBase, rawContractAddress),
    validatePaymentRelayPool(rawRelays, rawContractAddress),
  ]);
  const status = await queryVaultStatus(rawContractAddress, account.address);
  if (!status.currentMember) throw new Error("Only an active vault card can transfer shared funds");
  if (recipient === status.contractAddress || recipient === account.address || relays.some((relay) => relay.address === recipient)) {
    throw new Error("Recipient must differ from the vault, active card and payment relays");
  }
  const spendableBalance = BigInt(status.balance) - BigInt(feeGranter ? PAYMENT_RELAY.paymentFeeBase : "0");
  if (BigInt(amount) > spendableBalance) throw new Error("Amount plus the network fee exceeds the shared vault balance");
  const orderedRelays = shuffledRelayRoute(relays);
  const route = orderedRelays.map((relay) => relay.address);
  const paymentId = randomBytes(32).toString("hex");
  const signDoc = makeRelayPaymentSignDoc(
    account.address,
    status.contractAddress,
    route,
    recipient,
    amount,
    paymentId,
    Buffer.from(account.publicKey, "hex"),
    chainAccount.accountNumber,
    chainAccount.sequence,
    feeGranter,
  );
  return storeVaultReview(account, {
    action: "relay-transfer",
    signer: account.address,
    contractAddress: status.contractAddress,
    target: recipient,
    amount,
    fee: PAYMENT_RELAY.paymentFeeBase,
    feeGranter,
    controllerBalance,
    vaultBalance: status.balance,
    relayCodeId: PAYMENT_RELAY.codeId,
    route,
    paymentId,
  }, signDoc, orderedRelays.map((relay) => relay.slot));
});

handleIpc("vault:execute", async (_event, rawReviewId: unknown) => {
  const session = cardTransfers;
  if (sendInProgress) throw new Error("Another transaction is already in progress");
  const reviewId = validateReviewId(rawReviewId, "vault");
  sendInProgress = true;
  try {
    const pending = pendingVaultReviews.get(reviewId);
    if (!pending || pending.expiresAt <= Date.now()) {
      pendingVaultReviews.delete(reviewId);
      throw new Error("Vault review expired; review the operation again");
    }
    if (pending.review.codeId !== CARD_VAULT.codeId) throw new Error("Vault code configuration changed after review");
    if ((pending.review.action === "setup-relays" || pending.review.action === "relay-transfer")
      && pending.review.relayCodeId !== PAYMENT_RELAY.codeId) {
      throw new Error("Payment relay code configuration changed after review");
    }
    const account = await accountSummary();
    requireIpiAccount(account);
    if (!account.cardConnected) throw new Error("Insert or tap the IPI Card that opened this wallet session");
    if (account.address !== pending.review.signer || account.publicKey !== pending.publicKey || account.credentialSalt !== pending.credentialSalt) {
      throw new Error("The signing card changed after vault review");
    }
    if (pending.review.contractAddress) {
      const status = await queryVaultStatus(pending.review.contractAddress, account.address);
      if (pending.review.action === "invite" && !status.currentMember) throw new Error("The active card is no longer a vault member");
      if (pending.review.action === "invite") {
        const requiredVaultBalance = BigInt(pending.review.feeGranter ? pending.review.fee : "0") + 1n;
        if (BigInt(status.balance) < requiredVaultBalance) throw new Error("The shared wallet can no longer initialize the invited card controller");
      }
      if (pending.review.action === "accept" && !status.currentInvitation) throw new Error("The invitation is no longer valid");
      if (pending.review.action === "cancel") {
        if (!status.currentMember) throw new Error("The active card is no longer a vault member");
        if (!pending.review.target) throw new Error("The reviewed invitation target is missing");
        await requireCancelableInvitation(status.contractAddress, pending.review.target);
      }
      if (pending.review.action === "remove") {
        if (!status.currentMember) throw new Error("The active card is no longer a vault member");
        if (status.memberCount <= 1) throw new Error("The final active card cannot be removed");
        if (!pending.review.target) throw new Error("The reviewed card target is missing");
        const member = await queryVaultSmart(status.contractAddress, { member: { address: pending.review.target } });
        if (!member?.member) throw new Error("The card is no longer a vault member");
      }
      if (pending.review.action === "setup-relays" && !status.currentMember) {
        throw new Error("The active card is no longer a vault member");
      }
      if (pending.review.action === "relay-transfer") {
        if (!status.currentMember) throw new Error("The active card is no longer a vault member");
        if (!pending.review.route || pending.review.route.length !== PAYMENT_RELAY.count) {
          throw new Error("The reviewed payment relay route is incomplete");
        }
        const currentPool = await validatePaymentRelayPool(pending.review.route, status.contractAddress);
        if (currentPool.some((relay, index) => pending.routeSlots?.[index] !== relay.slot)) {
          throw new Error("Payment relay slot configuration changed after review");
        }
        const spendableBalance = BigInt(status.balance) - BigInt(pending.review.feeGranter ? pending.review.fee : "0");
        if (!pending.review.amount || BigInt(pending.review.amount) > spendableBalance) {
          throw new Error("The vault balance changed after review");
        }
      }
    }
    const { feeGranter, fee, action } = pending.review;
    if (feeGranter && feeGranter !== pending.review.contractAddress) {
      throw new Error("The reviewed fee granter does not match the shared wallet");
    }
    const [feeBalance, grant] = await Promise.all([
      queryBalance(feeGranter ?? account.address),
      pending.review.contractAddress && (feeGranter || action === "accept")
        ? queryVaultFeeGrant(pending.review.contractAddress, account.address) : null,
    ]);
    if (action === "accept") requireInvitationGrant(grant);
    if (feeGranter && !coversVaultFee(grant, fee, action === "accept")) {
      throw new Error("The shared wallet fee grant is no longer available");
    }
    if (BigInt(feeBalance) < BigInt(fee)) {
      throw new Error(feeGranter ? "The shared wallet can no longer pay the network fee"
        : "The active card address cannot pay the network fee");
    }
    if (!unlockSession?.matches(pending.publicKey)) throw new Error("Unlock the IPI Card in Security before signing");
    requireCurrentSession(session);
    if (pendingVaultReviews.get(reviewId) !== pending || pending.expiresAt <= Date.now()) {
      throw new Error("Review this vault operation again before signing");
    }
    pendingVaultReviews.delete(reviewId);
    const { txBytes, expectedHash } = await signReviewedTransaction(pending);
    requireCurrentSession(session);
    const signed = await broadcastAndConfirm(txBytes, expectedHash);
    const contractAddress = pending.review.action === "create"
      ? instantiatedContractAddress(signed.events)
      : pending.review.contractAddress;
    if (!contractAddress) throw new Error("Vault address is unavailable after confirmation");
    await verifyVaultContract(contractAddress);
    let relayAddresses: string[] | undefined;
    if (pending.review.action === "setup-relays") {
      try {
        const created = instantiatedContractAddresses(signed.events, "Created payment relay");
        if (created.length !== PAYMENT_RELAY.count) {
          throw new Error("relay setup transaction did not report exactly five contracts");
        }
        const relays = await validatePaymentRelayPool(created, contractAddress);
        relayAddresses = relays.sort((left, right) => left.slot - right.slot).map((relay) => relay.address);
      } catch (error) {
        throw new Error(`Transaction ${signed.txHash} is confirmed, but relay discovery failed: ${error instanceof Error ? error.message : "unknown error"}. Do not retry; recover the five addresses from this transaction`);
      }
    }
    if (pending.review.action === "relay-transfer") {
      try {
        verifyRelayPaymentEvents(signed.events, { ...pending.review, routeSlots: pending.routeSlots });
      } catch (error) {
        throw new Error(`Payment transaction ${signed.txHash} is confirmed, but public event verification failed: ${error instanceof Error ? error.message : "unknown error"}. Do not send it again`);
      }
    }
    return {
      ...pending.review,
      txHash: signed.txHash,
      height: signed.height,
      contractAddress,
      relayAddresses,
      signatureVerified: true,
    };
  } finally {
    sendInProgress = false;
  }
});

function createWindow(): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1040,
    minHeight: 700,
    frame: false,
    resizable: true,
    backgroundColor: "#100f19",
    title: "IPI Wallet",
    icon: appIconPath,
    show: false,
    webPreferences: {
      preload: join(currentDir, "preload.cjs"),
      additionalArguments: sharedPath === undefined ? [] : ["--ipi-shared-wallet"],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      devTools: isDevelopment,
    },
  });
  mainWindow = window;

  window.removeMenu();
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  window.on("blur", clearAllUnlocks);
  window.on("minimize", clearAllUnlocks);
  // Follow native changes too, including a title bar double click or window
  // manager shortcut. Full-screen transitions can finish asynchronously.
  const notifyState = () => {
    if (window === mainWindow && !window.isDestroyed() && !window.webContents.isDestroyed()) {
      window.webContents.send("window:state-changed", windowState(window));
    }
  };
  window.on("maximize", notifyState);
  window.on("unmaximize", notifyState);
  window.on("restore", notifyState);
  window.on("enter-full-screen", notifyState);
  window.on("leave-full-screen", notifyState);
  window.once("ready-to-show", () => window.show());
  window.webContents.on("did-start-loading", () => cardContacts.lock());
  window.once("closed", () => {
    cardContacts.lock();
    if (mainWindow === window) mainWindow = null;
  });
  window.webContents.once("did-finish-load", () => startCardWatcher(window));

  if (app.isPackaged) void window.loadURL(walletEntry);
  else if (isDevelopment) void window.loadURL("http://127.0.0.1:5173");
  else void window.loadFile(join(currentDir, "../dist/index.html"));
}

function startCardWatcher(window: BrowserWindow): void {
  if (window.isDestroyed() || applicationQuitting) return;
  if (cardWatcherRestartTimer) clearTimeout(cardWatcherRestartTimer);
  cardWatcherRestartTimer = null;
  const previousWatcher = cardWatcher;
  cardWatcher = null;
  previousWatcher?.kill();
  const watcher = spawn(pythonExecutable, [cardBridgePath, "watch"], { env: hardenedPythonEnvironment(app.isPackaged) });
  cardWatcher = watcher;
  let pending = "";
  watcher.stdout.setEncoding("utf8");
  watcher.stderr.resume();
  watcher.stdout.on("data", (chunk: string) => {
    pending += chunk;
    if (Buffer.byteLength(pending) > 64 * 1024) {
      pending = "";
      watcher.kill();
      return;
    }
    const lines = pending.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      try {
        const message = JSON.parse(line) as { event?: string; reader?: string };
        // The ACR1281U exposes sibling PC/SC slots. Opening the active slot can
        // briefly toggle another slot, which must not be interpreted as a
        // physical card removal/reinsertion or it creates a refresh loop.
        if (activeCardReader && message.reader && message.reader !== activeCardReader) {
          if (message.event === "removed" || activeCardHasIpiApplet) continue;
        }
        if (message.event === "inserted") {
          if (removalConfirmationTimer) {
            clearTimeout(removalConfirmationTimer);
            removalConfirmationTimer = null;
          }
          // If this was only a reset of the active slot, renderer-side
          // debouncing coalesces it with its matching removal.
          cardContacts.lock();
          window.webContents.send("card:changed");
        } else if (message.event === "removed") {
          if (removalConfirmationTimer) clearTimeout(removalConfirmationTimer);
          const resetGuardRemaining = Math.max(0, ignoreCardEventsUntil - Date.now());
          const delay = Math.max(750, resetGuardRemaining + 150);
          const removedReader = message.reader;
          removalConfirmationTimer = setTimeout(() => {
            removalConfirmationTimer = null;
            clearAllUnlocks();
            void accountSummary().then((current) => {
              if (!current.cardConnected || current.reader !== removedReader) window.webContents.send("card:changed");
            });
          }, cardOperationActive ? Math.max(delay, 1_000) : delay);
        }
      } catch { /* Ignore malformed helper output. */ }
    }
  });
  watcher.once("exit", () => {
    if (cardWatcher !== watcher) return;
    cardWatcher = null;
    if (applicationQuitting || window.isDestroyed()) return;
    cardContacts.lock();
    window.webContents.send("card:changed", "monitor-stopped");
    cardWatcherRestartTimer = setTimeout(() => startCardWatcher(window), 1_500);
  });
}

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.whenReady().then(() => {
  if (!hasSingleInstanceLock) return;
  if (app.isPackaged) protocol.handle("ipi-wallet", request => walletAsset(join(currentDir, "../dist"), request));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  sweepRecovery();
  powerMonitor.on("resume", sweepRecovery);
  powerMonitor.on("lock-screen", clearAllUnlocks);
  powerMonitor.on("suspend", clearAllUnlocks);
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  applicationQuitting = true;
  clearTimeout(expiryTimer);
  sendInProgress = false;
  resetCardSession();
  cardWatcher?.kill();
  cardWatcher = null;
  if (cardWatcherRestartTimer) clearTimeout(cardWatcherRestartTimer);
  cardWatcherRestartTimer = null;
  if (removalConfirmationTimer) clearTimeout(removalConfirmationTimer);
  removalConfirmationTimer = null;
});
