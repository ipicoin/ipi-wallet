import type { PaymentTarget } from "./mainnet-types.js";

export type Asset = "ipi" | "ethereum" | "bitcoin";
export type CardContactsInfo =
  | { state: "missing" }
  | { state: "contactless"; contactless: true }
  | { state: "factory" | "active" | "blocked"; salt: string; tries: number; revision: number; contactless: boolean };
export type CardBook = { session: string; rows: Contact[] };
export interface CardContactsBridge {
  info(owner: string): Promise<CardContactsInfo>;
  initialize(owner: string, salt: string, credential: string, ipiCredential: string, ipiSalt: string | null): Promise<CardBook>;
  unlock(owner: string, salt: string, credential: string): Promise<CardBook>;
  save(owner: string, session: string, item: NewContact): Promise<CardBook>;
  remove(owner: string, session: string, id: string): Promise<CardBook>;
  lock(): Promise<void>;
  onLocked(callback: () => void): () => void;
}

export type Contact = { id: string; name: string; asset: Asset; address: string };
export type NewContact = Omit<Contact, "id"> & { id?: string };
export type IncomingPayment = {
  txHash: string;
  height: string;
  sender: string;
  recipient: string;
  amount: string;
  timestamp: string;
};
export type IncomingPage = { payments: IncomingPayment[]; page: number; more: boolean };
export type CheckoutReview = {
  reviewId: string;
  request: import("./checkout-types.js").CheckoutRequest;
  fee: string;
  total: string;
  expiresAt: number;
};
export type CheckoutOutcome = {
  checkoutId: string;
  txHash: string;
  height: string | null;
  code: number | null;
  state: "pending" | "rejected" | "failed" | "unverified" | "settled";
};

export interface PaymentBridge {
  recovery(owner: string): Promise<import("./transfer-types.js").RecoveryMode>;
  setRecovery(owner: string, enabled: boolean): Promise<import("./transfer-types.js").RecoveryMode>;
  incoming(owner: string, page: number): Promise<IncomingPage>;
  contacts(owner: string): Promise<Contact[]>;
  saveContact(owner: string, contact: NewContact): Promise<Contact[]>;
  removeContact(owner: string, id: string): Promise<Contact[]>;
  mainnetEnabled(target?: PaymentTarget): Promise<boolean>;
  reviewMainnet(chain: Exclude<Asset, "ipi">, recipient: string, amount: string, target?: PaymentTarget): Promise<import("./mainnet-types.js").MainnetReview>;
  executeMainnet(chain: Exclude<Asset, "ipi">, id: string, credential: string, salt: string, target?: PaymentTarget): Promise<import("./mainnet-types.js").MainnetResult>;
  mainnetHistory(chain: Exclude<Asset, "ipi">, target?: PaymentTarget): Promise<import("./mainnet-types.js").MainnetResult[]>;
  reviewCheckout(raw: string): Promise<CheckoutReview>;
  executeCheckout(id: string, credential: string, salt: string): Promise<CheckoutOutcome>;
  checkCheckout(owner: string, id: string): Promise<CheckoutOutcome>;
  checkoutHistory(owner: string): Promise<CheckoutOutcome[]>;
}
