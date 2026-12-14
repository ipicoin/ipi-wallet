export type MainnetIdentity = {
  chain: "ethereum" | "bitcoin";
  address: string;
  publicKey: string;
  credentialSalt: string;
};

// Monetary fields use decimal strings of wei or satoshis. ETH fees are upper bounds.
export type MainnetReview = {
  reviewId: string;
  expiresAt: string;
  chain: MainnetIdentity["chain"];
  sender: string;
  recipient: string;
  amount: string;
  fee: string;
  total: string;
  details: string[];
};

export type MainnetResult = MainnetReview & {
  state: "submitted" | "unknown";
  txHash: string;
};
