import { Rom } from "@ipi/rom";
import type { CardTransfer } from "./transfer-types.js";
import type { CheckoutOutcome } from "./wallet-types.js";

type Result = CardTransfer | CheckoutOutcome;
type Receipt = Pick<Result, "state" | "height" | "code"> & { checkout: boolean };
const receipts = new Rom<Receipt>(":memory:", "payment-receipts");

// The keyring remains the only persistent owner. Never pass a transaction,
// account, checkout request or signing material across this boundary.
export function recordPayment(entry: Result, action: "submit" | "include" | "reject" | "settle", input?: unknown) {
  const { state, height, code } = entry;
  const snapshot = { checkout: "checkoutId" in entry, state, height, code };
  const next = action === "submit" ? receipts.create("receipt", snapshot).value
    : receipts.decide("receipt", snapshot, action, input);
  Object.assign(entry, { state: next.state, height: next.height, code: next.code });
}
