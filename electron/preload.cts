import { contextBridge, ipcRenderer } from "electron";
import type { SharedBridge } from "./shared-types.js";
import type { AssetsBridge } from "./evm-types.js";
import type { CardContactsBridge, PaymentBridge } from "./wallet-types.js";
import type { CardTransfer, TransferLookup } from "./transfer-types.js";

export type NetworkStatus = {
  checkedAt: string;
  cosmos: { online: boolean; height: number | null; error: string | null };
};

export type CardSecurity = { supported: boolean; state: string; triesRemaining: number | null; retryLimit: number | null; recoverySupported: boolean; recoveryTriesRemaining: number | null; recoveryRetryLimit: number | null };
export type AccountStatus = { exists: boolean; installed: boolean; cardConnected: boolean; address: string | null; publicKey: string | null; reader: string; profile: string; credentialSalt: string | null; security: CardSecurity; unlocked: boolean };
export type ChainAccountStatus = { chain: "ethereum" | "bitcoin"; installed: boolean; initialized: boolean; address: string | null; publicKey: string | null; reader: string; profile: string; credentialSalt: string | null; authCounter: number | null; security: CardSecurity; unlocked: boolean };
export type VaultMember = { address: string };
export type VaultInvitation = { address: string };
export type VaultStatus = { contractAddress: string; codeId: string; balance: string; memberCount: number; currentMember: VaultMember | null; currentInvitation: VaultInvitation | null; members: VaultMember[]; invitations: VaultInvitation[] };

type WindowState = { maximized: boolean; fullScreen: boolean };
const windowControls = Object.freeze({
  minimize: (): Promise<void> => ipcRenderer.invoke("window:minimize"),
  toggleMaximize: (): Promise<void> => ipcRenderer.invoke("window:toggle-maximize"),
  close: (): Promise<void> => ipcRenderer.invoke("window:close"),
  getState: (): Promise<WindowState> => ipcRenderer.invoke("window:get-state"),
  onStateChanged(callback: (state: WindowState) => void): () => void {
    const listener = (_event: Electron.IpcRendererEvent, state: WindowState) => callback(state);
    ipcRenderer.on("window:state-changed", listener);
    return () => { ipcRenderer.removeListener("window:state-changed", listener); };
  },
});

const assets: AssetsBridge = {
  catalog: () => ipcRenderer.invoke("assets:catalog"),
  nfts: (owner, startAfter) => ipcRenderer.invoke("assets:nfts", owner, startAfter),
  nativeAddresses: (owner, ids) => ipcRenderer.invoke("assets:native-addresses", owner, ids),
  evmBalance: (owner, address, target) => ipcRenderer.invoke("assets:evm-balance", owner, address, target),
  copyNative: (owner, id, address) => ipcRenderer.invoke("assets:copy-native", owner, id, address),
  solanaTokens: (owner, address) => ipcRenderer.invoke("assets:solana-tokens", owner, address),
  watchBalance: (owner, id, address) => ipcRenderer.invoke("assets:watch-balance", owner, id, address),
};

const cardContacts: CardContactsBridge = {
  info: owner => ipcRenderer.invoke("card-contacts:info", owner),
  initialize: (owner, salt, credential, ipiCredential, ipiSalt) =>
    ipcRenderer.invoke("card-contacts:initialize", owner, salt, credential, ipiCredential, ipiSalt),
  unlock: (owner, salt, credential) => ipcRenderer.invoke("card-contacts:unlock", owner, salt, credential),
  save: (owner, session, item) => ipcRenderer.invoke("card-contacts:save", owner, session, item),
  remove: (owner, session, id) => ipcRenderer.invoke("card-contacts:remove", owner, session, id),
  lock: () => ipcRenderer.invoke("card-contacts:lock"),
  onLocked(callback) {
    const listener = () => callback();
    ipcRenderer.on("card-contacts:locked", listener);
    return () => { ipcRenderer.removeListener("card-contacts:locked", listener); };
  },
};

const payments: PaymentBridge = {
  recovery: owner => ipcRenderer.invoke("payments:recovery", owner),
  setRecovery: (owner, enabled) => ipcRenderer.invoke("payments:set-recovery", owner, enabled),
  incoming: (owner, page) => ipcRenderer.invoke("payments:incoming", owner, page),
  contacts: owner => ipcRenderer.invoke("contacts:list", owner),
  saveContact: (owner, value) => ipcRenderer.invoke("contacts:save", owner, value),
  removeContact: (owner, id) => ipcRenderer.invoke("contacts:remove", owner, id),
  mainnetEnabled: target => ipcRenderer.invoke("mainnet:enabled", target),
  reviewMainnet: (chain, recipient, amount, target) => ipcRenderer.invoke("mainnet:review", chain, recipient, amount, target),
  executeMainnet: (chain, id, credential, salt, target) => ipcRenderer.invoke("mainnet:execute", chain, id, credential, salt, target),
  mainnetHistory: (chain, target) => ipcRenderer.invoke("mainnet:history", chain, target),
  reviewCheckout: raw => ipcRenderer.invoke("checkout:review", raw),
  executeCheckout: (id, credential, salt) => ipcRenderer.invoke("checkout:execute", id, credential, salt),
  checkCheckout: (owner, id) => ipcRenderer.invoke("checkout:check", owner, id),
  checkoutHistory: owner => ipcRenderer.invoke("checkout:history", owner),
};

const shared: SharedBridge = {
  discover: card => ipcRenderer.invoke("shared:discover", card),
  acknowledge: (card, hash) => ipcRenderer.invoke("shared:acknowledge", card, hash),
  status: (card, vault) => ipcRenderer.invoke("shared:status", card, vault),
  page: (card, vault, inventory, cursor) => ipcRenderer.invoke("shared:page", card, vault, inventory, cursor),
  incoming: (card, vault, page) => ipcRenderer.invoke("shared:incoming", card, vault, page),
  itemHistory: (card, vault, token, page) => ipcRenderer.invoke("shared:item-history", card, vault, token, page),
  history: (card, vault, cursor) => ipcRenderer.invoke("shared:history", card, vault, cursor),
  review: (card, vault, action) => ipcRenderer.invoke("shared:review", card, vault, action),
  execute: id => ipcRenderer.invoke("shared:execute", id),
  copy: (card, target) => ipcRenderer.invoke("shared:copy", card, target),
};

contextBridge.exposeInMainWorld("ipiDesktop", Object.freeze({
  ...(process.argv.includes("--ipi-shared-wallet") ? { shared: Object.freeze(shared) } : {}),
  windowControls,
  cardContacts: Object.freeze(cardContacts),
  assets: Object.freeze(assets),
  portfolio: (owner: string, raw: string | null, request: import("./portfolio.js").PortfolioRequest) =>
    ipcRenderer.invoke("assets:portfolio", owner, raw, request),
  payments: Object.freeze(payments),
  getNetworkStatus: (): Promise<NetworkStatus> => ipcRenderer.invoke("network:status"),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke("external:open", url),
  copyAddress: (address: string): Promise<void> => ipcRenderer.invoke("clipboard:write-address", address),
  getWalletStatus: (): Promise<{ account: AccountStatus; chains: Record<"ethereum" | "bitcoin", ChainAccountStatus> }> => ipcRenderer.invoke("wallet:status"),
  logout: (): Promise<{ closed: boolean }> => ipcRenderer.invoke("wallet:logout"),
  planProfiles: (facts: import("./profile-plan.js").ProfileFacts) => ipcRenderer.invoke("wallet:plan-profiles", facts),
  verifyProfile: (asset: "ipi" | "ethereum" | "bitcoin", credential: string, expectedSalt: string): Promise<void> => ipcRenderer.invoke("wallet:verify-profile", asset, credential, expectedSalt),
  initializeChain: (chain: "ethereum" | "bitcoin", credential: string, recoveryCredential: string, expectedSalt: string | null): Promise<ChainAccountStatus> => ipcRenderer.invoke("chains:initialize", chain, credential, recoveryCredential, expectedSalt),
  recoverChainPassword: (chain: "ethereum" | "bitcoin", recoveryCredential: string, nextCredential: string, expectedSalt: string | null): Promise<ChainAccountStatus> => ipcRenderer.invoke("chains:recover", chain, recoveryCredential, nextCredential, expectedSalt),
  unlockChain: (chain: "ethereum" | "bitcoin", credential: string, expectedSalt: string | null): Promise<ChainAccountStatus> => ipcRenderer.invoke("chains:unlock", chain, credential, expectedSalt),
  changeChainPassword: (chain: "ethereum" | "bitcoin", currentCredential: string, nextCredential: string, expectedSalt: string | null): Promise<ChainAccountStatus> => ipcRenderer.invoke("chains:change-password", chain, currentCredential, nextCredential, expectedSalt),
  lockChain: (chain: "ethereum" | "bitcoin"): Promise<ChainAccountStatus> => ipcRenderer.invoke("chains:lock", chain),
  getChainBalance: (chain: "ethereum" | "bitcoin", address: string): Promise<{ chain: "ethereum" | "bitcoin"; address: string; amount: string }> => ipcRenderer.invoke("chains:balance", chain, address),
  initializeCard: (credential: string, recoveryCredential: string, expectedSalt: string | null): Promise<AccountStatus> => ipcRenderer.invoke("account:initialize-card", credential, recoveryCredential, expectedSalt),
  recoverCardPassword: (recoveryCredential: string, nextCredential: string, expectedSalt: string | null): Promise<AccountStatus> => ipcRenderer.invoke("security:recover", recoveryCredential, nextCredential, expectedSalt),
  unlockCard: (credential: string, expectedSalt: string | null): Promise<AccountStatus> => ipcRenderer.invoke("security:unlock", credential, expectedSalt),
  changeCardPassword: (currentCredential: string, nextCredential: string, expectedSalt: string | null): Promise<AccountStatus> => ipcRenderer.invoke("security:change-password", currentCredential, nextCredential, expectedSalt),
  lockCard: (): Promise<AccountStatus> => ipcRenderer.invoke("security:lock"),
  onCardChanged: (callback: (monitorStopped: boolean) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, reason: unknown) => callback(reason === "monitor-stopped");
    ipcRenderer.on("card:changed", listener);
    return () => ipcRenderer.removeListener("card:changed", listener);
  },
  onSecurityLocked: (callback: () => void): (() => void) => {
    const listener = () => callback();
    ipcRenderer.on("security:locked", listener);
    return () => ipcRenderer.removeListener("security:locked", listener);
  },
  getBalance: (address: string): Promise<{ address: string; amount: string }> => ipcRenderer.invoke("account:balance", address),
  reviewSend: (recipient: string, amount: string) => ipcRenderer.invoke("send:review", recipient, amount),
  executeSend: (reviewId: string): Promise<CardTransfer> => ipcRenderer.invoke("send:execute", reviewId),
  listCardTransfers: (owner: string, page = 0): Promise<CardTransfer[]> => ipcRenderer.invoke("send:history", owner, page),
  inspectTransfer: (owner: string, hash: string): Promise<TransferLookup> => ipcRenderer.invoke("send:inspect", owner, hash),
  recheckCardTransfer: (owner: string, hash: string): Promise<CardTransfer> => ipcRenderer.invoke("send:recheck", owner, hash),
  copyTransactionHash: (owner: string, hash: string): Promise<void> => ipcRenderer.invoke("clipboard:write-tx-hash", owner, hash),
  getVaultConfiguration: (): Promise<VaultConfiguration> => ipcRenderer.invoke("vault:configuration"),
  getVaultStatus: (contractAddress: string): Promise<VaultStatus> => ipcRenderer.invoke("vault:status", contractAddress),
  getVaultRelayPoolStatus: (contractAddress: string, relays: string[]): Promise<{ vault: string; relays: string[] }> => ipcRenderer.invoke("vault:relay-pool-status", contractAddress, relays),
  reviewVaultCreate: (): Promise<VaultReview> => ipcRenderer.invoke("vault:review-create"),
  reviewVaultInvite: (contractAddress: string, cardAddress: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-invite", contractAddress, cardAddress),
  reviewVaultAccept: (contractAddress: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-accept", contractAddress),
  reviewVaultCancel: (contractAddress: string, cardAddress: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-cancel", contractAddress, cardAddress),
  reviewVaultRemove: (contractAddress: string, cardAddress: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-remove", contractAddress, cardAddress),
  reviewVaultRelaySetup: (contractAddress: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-setup-relays", contractAddress),
  reviewVaultRelayTransfer: (contractAddress: string, relays: string[], recipient: string, amount: string): Promise<VaultReview> => ipcRenderer.invoke("vault:review-relay-transfer", contractAddress, relays, recipient, amount),
  executeVaultAction: (reviewId: string): Promise<VaultResult> => ipcRenderer.invoke("vault:execute", reviewId),
}));

export type VaultConfiguration = { available: boolean; codeId: string | null; chainId: string; relayAvailable: boolean; relayCodeId: string | null; relayCount: number };
export type VaultReview = { reviewId: string; expiresAt: string; action: "create" | "invite" | "accept" | "cancel" | "remove" | "setup-relays" | "relay-transfer"; signer: string; contractAddress: string | null; target: string | null; amount: string | null; fee: string; feeGranter: string | null; controllerBalance: string; vaultBalance: string | null; chainId: string; codeId: string; relayCodeId?: string; route?: string[]; paymentId?: string };
export type VaultResult = VaultReview & { txHash: string; height: string; contractAddress: string; relayAddresses?: string[]; signatureVerified: boolean };
