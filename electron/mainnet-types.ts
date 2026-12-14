import type { EvmCurrency, EvmTarget } from "./evm-types.js";
import type { NativeTarget } from "./native-coins.js";

export type PaymentTarget = EvmTarget | NativeTarget;

export type MainnetIdentity = {
  chain: "ethereum" | "bitcoin";
  address: string;
  publicKey: string;
  credentialSalt: string;
  target?: PaymentTarget;
};

// Amounts use asset base units. Fees and total refer to the native coin only.
export type MainnetReview = {
  reviewId: string;
  asset?: EvmCurrency;
  coin?: NativeTarget;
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
