// Display amounts entered by users are IPI. All read models, review amounts and listing prices are aipi.
export type SharedAction =
  | { kind: "create"; amount: string } // "0" for an empty account
  | { kind: "accept" }
  | { kind: "invite" | "remove" | "cancelInvite"; address: string }
  | { kind: "deposit"; amount: string }
  | { kind: "send"; recipient: string; amount: string }
  | { kind: "buy"; tokenId: string; listingId: string; price: string }
  | { kind: "list"; tokenId: string; listingId: string | null; priceIpi: string; expiresHeight: string }
  | { kind: "cancel"; tokenId: string; listingId: string }
  | { kind: "transfer"; tokenId: string; listingId: string | null; recipient: string }
  | { kind: "migrate"; tokenIds: string[] }
  | { kind: "physical"; message: string }; // JSON exported by NFT Pokédex
export type SharedStatus = {
  budget: { create: string; standard: string; reserve: string; deposit: string; funded: boolean };
  pendingHash?: string; canAcknowledge?: boolean; notice?: string; chainId: string; card: string; cardBalance: string; height: string;
  vault: string | null; role: "none" | "member" | "invited"; balance: string;
  members: string[]; invitations: string[]; digital: string; physical: string | null;
};
export type SharedListing = { seller: string; listingId: string; price: string; expiresHeight: string };
export type SharedItem = {
  tokenId: string; listing: SharedListing | null;
  origin?: "Created" | "Purchased" | "Received";
  acquisition?: ItemEvent | null;
  purchase: { price: string; height: string; controller: string } | null;
};
export type SharedInventory = "digital" | "market" | "personal" | "physical" | "personalPhysical";
export type SharedPage = { items: SharedItem[]; next: string | null };
export type SharedReview = {
  reviewId: string; expiresAt: string; chainId: string; card: string; vault: string | null;
  action: SharedAction["kind"]; fee: string; details: { label: string; value: string }[]; warnings: string[];
};
export type SharedReceipt = { txHash: string; vault: string; height: string };
export type SharedEntry = {
  id: string; height: string; action: string; controller: string;
  amount: string | null; address: string | null; tokenId: string | null;
};
export type ItemEvent = {
  mint?: boolean;
  txHash: string; timestamp: string; height: string; sender: string; recipient: string; price: string | null;
};
export type SharedAccess = { vault: string; role: "member" | "invited"; members: number };
export type SharedBridge = {
  discover(card: string): Promise<SharedAccess[]>;
  itemHistory(card: string, vault: string, token: string, page: number): Promise<{ entries: ItemEvent[]; more: boolean }>;
  acknowledge(card: string, hash: string): Promise<void>;
  incoming(card: string, vault: string, page: number): Promise<import("./wallet-types.js").IncomingPage>;
  history(card: string, vault: string, cursor?: string): Promise<{ entries: SharedEntry[]; next: string | null }>;
  // Passing a vault explicitly checks membership or a pending invitation and remembers it on this device.
  status(card: string, vault?: string): Promise<SharedStatus>;
  page(card: string, vault: string, inventory: SharedInventory, cursor?: string): Promise<SharedPage>;
  review(card: string, vault: string | null, action: SharedAction): Promise<SharedReview>;
  execute(reviewId: string): Promise<SharedReceipt>;
  copy(card: string, address: string): Promise<void>;
};
